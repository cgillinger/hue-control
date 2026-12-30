const bridge = require('./hue/bridge');
const finder = require('./finder');
const shows = require('./shows');
const contactLog = require('./contactLog');

// Lamps and plugs as things to add to and remove from the bridge.

const PACE = { pollMs: 4000, polls: 15, attempts: 2 };

function fail(code, message) {
  const e = new Error(message);
  e.code = code;
  return e;
}

// The six characters printed on a Hue lamp are the end of its Zigbee address.
const serialOf = (z) => (z?.mac_address || '').replace(/:/g, '').slice(-6).toUpperCase();

function cleanSerial(input) {
  // Hexadecimal, so a letter O can only be a misread zero.
  const serial = String(input ?? '').replace(/\s/g, '').toUpperCase().replace(/O/g, '0');
  if (!/^[0-9A-F]{6}$/.test(serial)) throw fail('INVALID', 'Serienumret ska vara sex tecken, 0–9 och A–F');
  return serial;
}

const lightIdOf = (device) => (device.services || []).find((s) => s.rtype === 'light')?.rid;
const holds = (room, deviceId) => (room.children || []).some((c) => c.rid === deviceId);
const title = (x) => (x.metadata?.name || '(namnlös)').trim();

const uses = (node, lightId) => bridge.collectRids(node, new Set(['light']), new Set()).has(lightId);

// The routine's settings without the lamp, or null if it cannot go on without
// it: no other lamp left, or the lamp is named somewhere we do not know how to
// edit. An entry that runs out of lamps is dropped, never left empty, since an
// empty list could be read as the whole room.
function withoutLight(configuration, lightId) {
  if (!Array.isArray(configuration?.where)) return null;
  const where = configuration.where
    .map((w) => (uses(w.items, lightId) ? { ...w, items: w.items.filter((i) => i.rid !== lightId) } : w))
    .filter((w) => !Array.isArray(w.items) || w.items.length);
  const next = { ...configuration, where };
  return where.length && !uses(next, lightId) ? next : null;
}

async function list() {
  const [devices, zigbee, rooms, lights, scenes, behaviors] = await Promise.all([
    bridge.getDevices(), bridge.getZigbee(), bridge.getRooms(), bridge.getLights(),
    bridge.getScenes(), bridge.getBehaviors(),
  ]);
  const outages = contactLog.current();
  return devices.filter(lightIdOf).map((d) => {
    const lightId = lightIdOf(d);
    const z = zigbee.find((x) => x.owner?.rid === d.id);
    const room = rooms.find((r) => holds(r, d.id));
    const light = lights.find((l) => l.id === lightId);
    const routines = behaviors.filter((b) => uses(b.configuration, lightId));
    return {
      id: d.id,
      lightId,
      name: title(d),
      serial: serialOf(z),
      reachable: !z || z.status === 'connected',
      outage: outages.get(d.id),
      plug: light?.metadata?.archetype === 'plug',
      room: room ? { id: room.id, name: title(room) } : null,
      // What would lose this lamp if it were removed.
      usedBy: [
        ...scenes.filter((s) => uses(s.actions, lightId)).map((s) => {
          const place = rooms.find((r) => r.id === s.group?.rid);
          return `scenen ${title(s)}${place ? ` (${title(place)})` : ''}`;
        }),
        ...routines.filter((b) => withoutLight(b.configuration, lightId)).map((b) => `rutinen ${title(b)}`),
      ],
      // Routines the bridge will delete along with the lamp.
      endsRoutines: routines.filter((b) => !withoutLight(b.configuration, lightId)).map(title),
    };
  }).sort((a, b) => a.reachable - b.reachable || a.name.localeCompare(b.name, 'sv'));
}

// --- adding -----------------------------------------------------------------

// The search takes a minute or two, so it runs on its own and is polled.
let job = null;
const status = () => job && { state: job.state, serial: job.serial, name: job.name, message: job.message };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const findBySerial = async (serial) => (await bridge.getZigbee()).find((z) => serialOf(z) === serial);

async function search(serial, pace) {
  for (let attempt = 0; attempt < pace.attempts; attempt++) {
    await bridge.apiV1('POST', '/lights', { deviceid: [serial] });
    for (let i = 0; i < pace.polls; i++) {
      await sleep(pace.pollMs);
      const hit = await findBySerial(serial).catch(() => null); // busy bridge: look again
      if (hit) return hit.owner.rid;
    }
  }
  return null;
}

async function place(deviceId, name, roomId) {
  await bridge.renameDevice(deviceId, name);
  if (!roomId) return;
  const rooms = await bridge.getRooms();
  const room = rooms.find((r) => r.id === roomId);
  if (!room) throw new Error('Rummet finns inte längre');
  if (rooms.some((r) => holds(r, deviceId))) return;
  await bridge.setRoomChildren(roomId, [...(room.children || []), { rid: deviceId, rtype: 'device' }]);
}

async function add({ serial: raw, name: rawName, roomId }, pace = PACE) {
  const serial = cleanSerial(raw);
  const name = typeof rawName === 'string' ? rawName.trim() : '';
  if (!name || name.length > 32) throw fail('INVALID', 'Namnet ska vara 1–32 tecken');
  if (job?.state === 'searching') throw fail('BUSY', `Söker redan efter ${job.serial}`);
  const mine = (job = { state: 'searching', serial, name });
  try {
    const [known, rooms] = await Promise.all([list(), bridge.getRooms()]);
    if (roomId && !rooms.some((r) => r.id === roomId)) throw fail('INVALID', 'Rummet finns inte');
    const old = known.find((l) => l.serial === serial);
    if (old) {
      throw fail('EXISTS', `${serial} finns redan: ${old.name}${old.room ? ` i ${old.room.name}` : ''}`);
    }
  } catch (err) {
    job = null;
    throw err;
  }
  mine.done = (async () => {
    try {
      const deviceId = await search(serial, pace);
      if (!deviceId) {
        mine.message = `Hittade inte ${serial}. Kontrollera att lampan är tänd och prova närmare bryggan.`;
        mine.state = 'not_found';
        return;
      }
      try {
        await place(deviceId, name, roomId);
        mine.message = `${name} är tillagd`;
      } catch (err) {
        mine.message = `Lampan är tillagd, men namn eller rum kunde inte sparas: ${err.message}`;
      }
      mine.state = 'added';
    } catch (err) {
      mine.message = err.message;
      mine.state = 'failed';
    }
  })();
  return status();
}

// --- removing ---------------------------------------------------------------

async function remove(deviceId) {
  const device = (await bridge.getDevices()).find((d) => d.id === deviceId);
  const lightId = device && lightIdOf(device);
  if (!lightId) throw fail('NOT_FOUND', 'Lampan finns inte');
  const v1 = (await bridge.getLights()).find((l) => l.id === lightId)?.id_v1;
  if (!/^\/lights\/\w+$/.test(v1 || '')) throw fail('INVALID', 'Lampan kan inte tas bort härifrån');
  await finder.yieldTo(lightId);
  await shows.yieldTo(lightId);
  // The bridge deletes a whole routine when one of its lamps goes, so take the
  // lamp out first. If that fails we stop here, with the lamp still in place.
  for (const b of await bridge.getBehaviors()) {
    const next = uses(b.configuration, lightId) && withoutLight(b.configuration, lightId);
    if (next) await bridge.setBehaviorConfig(b.id, next);
  }
  await bridge.apiV1('DELETE', v1);
}

module.exports = { list, add, status, remove, cleanSerial, current: () => job };
