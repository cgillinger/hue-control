const db = require('./db');
const bridge = require('./hue/bridge');
const tap = require('./hue/tap');

// Reads and rewrites tap switches on the bridge. The bridge has no
// transactions, so every write is preceded by a snapshot we can put back.

const TYPES = new Set(['toggle', 'scene', 'on', 'off', 'none']);
const HOME = { id: '0', name: 'Hela huset' };

function fail(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

// --- reading ----------------------------------------------------------------

async function readState() {
  const [sensors, rules, resourcelinks, scenes, groups, lights, devices, behaviors] = await Promise.all([
    ...['/sensors', '/rules', '/resourcelinks', '/scenes', '/groups', '/lights'].map((p) => bridge.apiV1('GET', p)),
    bridge.getDevices(),
    bridge.getBehaviors(),
  ]);
  const switches = [];
  for (const device of devices) {
    const sensorId = /^\/sensors\/(\w+)$/.exec(device.id_v1 || '')?.[1];
    if (device.product_data?.model_id !== 'ZGPSWITCH' || !sensors[sensorId]) continue;
    const own = Object.entries(rules)
      .map(([id, r]) => ({ id, ...r }))
      .filter((r) => tap.isTiedTo(r, sensorId));
    const linkEntry = Object.entries(resourcelinks).find(
      ([, l]) => l.classid === 10001 && l.links?.includes(`/sensors/${sensorId}`));
    const link = linkEntry ? { id: linkEntry[0], links: linkEntry[1].links } : null;
    switches.push({
      id: device.id,
      name: device.metadata?.name || sensors[sensorId].name,
      sensorId,
      lastUpdated: sensors[sensorId].state?.lastupdated,
      rules: own,
      link,
      revision: tap.revision(own, link?.links),
      buttons: tap.parse(own, sensorId),
      managedElsewhere: behaviors.some(
        (b) => bridge.collectRids(b, new Set(['device']), new Set()).has(device.id)),
    });
  }
  return { switches, scenes, groups, lights };
}

// The places a button can act on and the scenes offered for each. Listing and
// validation both use this, so what is shown is what can be saved.
function catalog({ switches, scenes, groups, lights }) {
  const used = switches.flatMap((s) => s.buttons.map((b) => b.action)).filter((a) => a.groupId);
  const lightNames = (ids) => (ids || []).map((id) => lights[id]?.name).filter(Boolean);
  const ids = Object.keys(groups).filter(
    (id) => ['Room', 'Zone'].includes(groups[id].type) || used.some((a) => a.groupId === id));
  return [
    { ...HOME, lights: lightNames(Object.keys(lights)), scenes: [] },
    ...ids.map((id) => {
      const members = new Set(groups[id].lights);
      const offered = Object.entries(scenes).filter(([sceneId, s]) =>
        (s.type === 'GroupScene' ? s.group === id : s.lights?.length && s.lights.every((l) => members.has(l))) ||
        used.some((a) => a.groupId === id && a.sceneId === sceneId));
      return {
        id,
        name: groups[id].name,
        lights: lightNames(groups[id].lights),
        scenes: offered.map(([sceneId, s]) => ({ id: sceneId, name: s.name, lights: lightNames(s.lights) })),
      };
    }),
  ];
}

function label(action, groups, scenes) {
  if (action.type === 'none') return 'Gör ingenting';
  if (action.type === 'custom') return 'Egen inställning';
  const place = action.groupId === '0' ? HOME.name : groups[action.groupId]?.name || 'Okänt rum';
  const scene = action.sceneId ? scenes[action.sceneId]?.name || 'okänd scen' : null;
  if (action.type === 'scene') return `${place}: ${scene}`;
  const verb = { toggle: 'av/på', on: 'tänd', off: 'släck' }[action.type];
  return `${place} ${verb}${scene ? ` (${scene})` : ''}`;
}

const newestSnapshot = (deviceId) =>
  db.prepare(
    "SELECT * FROM switch_snapshots WHERE device_id = ? AND reason != 'rolled_back' ORDER BY id DESC LIMIT 1"
  ).get(deviceId);

async function list() {
  const state = await readState();
  return {
    switches: state.switches.map((s) => ({
      id: s.id,
      name: s.name,
      kind: 'tap',
      revision: s.revision,
      managedElsewhere: s.managedElsewhere,
      canRestore: !!newestSnapshot(s.id),
      // v1 timestamps are UTC without saying so.
      lastUsed: s.lastUpdated && s.lastUpdated !== 'none' ? `${s.lastUpdated}Z` : null,
      buttons: s.buttons.map((b) => ({ ...b, label: label(b.action, state.groups, state.scenes) })),
    })),
    groups: catalog(state),
  };
}

// --- writing ----------------------------------------------------------------

const queues = new Map();

// One write at a time per switch, so two saves cannot interleave.
function serialize(id, job) {
  const run = (queues.get(id) || Promise.resolve()).then(job);
  queues.set(id, run.catch(() => {}));
  return run;
}

async function findSwitch(id) {
  const state = await readState();
  const sw = state.switches.find((s) => s.id === id);
  if (!sw) throw fail('NOT_FOUND', 'Strömbrytaren finns inte');
  return { state, sw };
}

function assertWritable(sw, revision) {
  if (sw.revision !== revision) throw fail('CHANGED', 'Strömbrytaren har ändrats på annat håll');
  if (sw.managedElsewhere) throw fail('MANAGED_ELSEWHERE', 'Strömbrytaren styrs av en automation i Hue-appen');
}

const snapshotOf = (sw) => ({
  rules: sw.rules.map(({ id, name, status, recycle, conditions, actions }) =>
    ({ id, name, status, recycle, conditions, actions })),
  link: sw.link,
});

function takeSnapshot(sw, reason) {
  return db
    .prepare('INSERT INTO switch_snapshots (device_id, device_name, data, reason) VALUES (?, ?, ?, ?)')
    .run(sw.id, sw.name, JSON.stringify(snapshotOf(sw)), reason).lastInsertRowid;
}

const writable = ({ name, conditions, actions }) => ({ name, conditions, actions });

// Bring the switch's rules from what is live to `target`. A target rule with the
// id of a live rule updates it in place, others are created. Surplus rules leave
// the link before they are deleted. Scenes are never touched.
async function reconcile(sw, target, keepLinks = []) {
  const live = new Map(sw.rules.map((r) => [r.id, r]));
  const kept = [];
  const missing = [];
  for (const rule of target) {
    const current = live.get(rule.id);
    // A PUT leaves the status alone, so a rule with the wrong one is replaced.
    if (current && current.status === rule.status) kept.push(rule);
    else missing.push(rule);
  }
  for (const rule of kept) {
    if (tap.stable(writable(rule)) !== tap.stable(writable(live.get(rule.id)))) {
      await bridge.apiV1('PUT', `/rules/${rule.id}`, writable(rule));
    }
  }
  const ids = kept.map((r) => r.id);
  for (const rule of missing) {
    const body = { ...writable(rule), status: rule.status, recycle: rule.recycle ?? true };
    ids.push((await bridge.apiV1('POST', '/rules', body))[0].success.id);
  }

  const surplus = [...live.keys()].filter((id) => !kept.some((r) => r.id === id));
  const actions = target.flatMap((r) => r.actions);
  const links = new Set(
    (sw.link?.links || []).filter((l) => !surplus.some((id) => l === `/rules/${id}`)));
  links.add(`/sensors/${sw.sensorId}`);
  for (const l of keepLinks) if (!l.startsWith('/rules/')) links.add(l);
  for (const id of ids) links.add(`/rules/${id}`);
  for (const a of actions) {
    const group = /^\/groups\/(\w+)\//.exec(a.address)?.[1];
    if (group && group !== '0') links.add(`/groups/${group}`);
    if (a.body?.scene) links.add(`/scenes/${a.body.scene}`);
  }
  if (!sw.link) {
    if (ids.length) {
      await bridge.apiV1('POST', '/resourcelinks', {
        name: sw.name.slice(0, 32),
        description: 'Knappinställningar',
        type: 'Link',
        classid: 10001,
        recycle: false,
        links: [...links],
      });
    }
  } else if (tap.stable([...links].sort()) !== tap.stable([...sw.link.links].sort())) {
    await bridge.apiV1('PUT', `/resourcelinks/${sw.link.id}`, { links: [...links] });
  }
  for (const id of surplus) await bridge.apiV1('DELETE', `/rules/${id}`);
}

// Snapshot, write, verify; on any failure try to put the snapshot back.
async function apply(sw, reason, target, keepLinks, verify) {
  const before = snapshotOf(sw);
  const snapshotId = takeSnapshot(sw, reason);
  try {
    await reconcile(sw, target, keepLinks);
    const after = await findSwitch(sw.id);
    if (!verify(after.sw)) throw fail('VERIFY_FAILED', 'Bryggan sparade inte det som valdes');
  } catch (err) {
    let rolledBack = false;
    try {
      // Re-read: the failed step may or may not have taken effect.
      const { sw: now } = await findSwitch(sw.id);
      await reconcile(now, before.rules, before.link?.links);
      rolledBack = true;
      // Nothing changed, so undo should still reach the change before this one.
      db.prepare("UPDATE switch_snapshots SET reason = 'rolled_back' WHERE id = ?").run(snapshotId);
    } catch (rollbackErr) {
      console.error(`Kunde inte återställa strömbrytare ${sw.id}: ${rollbackErr.message}`);
    }
    err.rolledBack = rolledBack;
    err.message += rolledBack
      ? '. Ingenting ändrades.'
      : '. Det gick inte att återställa — kontrollera strömbrytaren.';
    throw err;
  }
  return list();
}

function readAction(action) {
  const { type, groupId, sceneId } = action || {};
  if (!TYPES.has(type)) throw fail('INVALID', 'Ogiltig åtgärd');
  if (type === 'none') return { type };
  if (typeof groupId !== 'string') throw fail('INVALID', 'Välj ett rum');
  if (type === 'scene' && !sceneId) throw fail('INVALID', 'Välj en scen');
  const withScene = (type === 'scene' || type === 'toggle') && sceneId;
  return { type, groupId, ...(withScene && { sceneId: String(sceneId) }) };
}

function setButton(id, n, { revision, action, replaceCustom }) {
  return serialize(id, async () => {
    const wanted = readAction(action);
    const { state, sw } = await findSwitch(id);
    assertWritable(sw, revision);
    if (sw.buttons[n - 1].action.type === 'custom' && replaceCustom !== true) {
      throw fail('CUSTOM', 'Knappen har en egen inställning som skulle skrivas över');
    }
    if (wanted.type !== 'none') {
      const group = catalog(state).find((g) => g.id === wanted.groupId);
      if (!group) throw fail('INVALID', 'Rummet finns inte');
      if (wanted.sceneId && !group.scenes.some((s) => s.id === wanted.sceneId)) {
        throw fail('INVALID', 'Scenen kan inte användas i det rummet');
      }
    }

    const own = tap.rulesForButton(sw.rules, sw.sensorId, n);
    const others = sw.rules.filter((r) => !own.includes(r));
    const free = own.filter((r) => r.status === 'enabled');
    const anyOn = (rule) => rule.conditions.find((c) => c.address.endsWith('/any_on'))?.value;
    const built = tap.buildRules(sw.sensorId, n, wanted);
    // Reuse the rule playing the same part first, then whatever is left.
    const matched = built.map((rule) => {
      const i = free.findIndex((r) => anyOn(r) === anyOn(rule));
      return i < 0 ? null : free.splice(i, 1)[0].id;
    });
    const target = built.map((rule, i) => ({ ...rule, id: matched[i] ?? free.shift()?.id }));

    return apply(sw, 'save', [...others, ...target], [], (now) =>
      tap.stable(now.buttons[n - 1].action) === tap.stable(wanted));
  });
}

function restore(id, { revision }) {
  return serialize(id, async () => {
    const { sw } = await findSwitch(id);
    assertWritable(sw, revision);
    const row = newestSnapshot(id);
    if (!row) throw fail('NOT_FOUND', 'Det finns inget att ångra');
    const snap = JSON.parse(row.data);
    const expected = tap.stable(tap.parse(snap.rules, sw.sensorId));
    return apply(sw, 'restore', snap.rules, snap.link?.links, (now) => tap.stable(now.buttons) === expected);
  });
}

function rename(id, name) {
  return serialize(id, async () => {
    const clean = typeof name === 'string' ? name.trim() : '';
    if (!clean || clean.length > 32) throw fail('INVALID', 'Namnet ska vara 1–32 tecken');
    await findSwitch(id);
    await bridge.renameDevice(id, clean);
    return list();
  });
}

module.exports = { list, setButton, restore, rename };
