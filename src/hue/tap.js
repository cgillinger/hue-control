const crypto = require('crypto');

// Pure translation between a tap switch's v1 rules and "what a button does".

// buttonevent codes of the ZGPSwitch; button 1 is the large one.
const CODES = { 1: '34', 2: '16', 3: '17', 4: '18' };
const BUTTONS = [1, 2, 3, 4];

const eventAddress = (sensorId) => `/sensors/${sensorId}/state/buttonevent`;

function stable(value) {
  if (Array.isArray(value)) return `[${value.map(stable).join(',')}]`;
  if (value && typeof value === 'object') {
    return `{${Object.keys(value).sort().map((k) => `${JSON.stringify(k)}:${stable(value[k])}`).join(',')}}`;
  }
  return JSON.stringify(value) ?? 'null';
}

const isTiedTo = (rule, sensorId) =>
  (rule.conditions || []).some((c) => c.address.startsWith(`/sensors/${sensorId}/`));

const rulesForButton = (rules, sensorId, n) =>
  rules.filter((r) =>
    (r.conditions || []).some((c) => c.address === eventAddress(sensorId) && c.value === CODES[n]));

// One rule in the exact shape we write, or null for anything else.
function readRule(rule, sensorId, n) {
  if (rule.status !== 'enabled' || rule.actions?.length !== 1) return null;
  const rest = [...rule.conditions];
  const take = (test) => {
    const i = rest.findIndex(test);
    return i < 0 ? null : rest.splice(i, 1)[0];
  };
  const event = take((c) => c.address === eventAddress(sensorId) && c.operator === 'eq' && c.value === CODES[n]);
  const changed = take((c) => c.address === `/sensors/${sensorId}/state/lastupdated` && c.operator === 'dx');
  const anyOn = take((c) =>
    /^\/groups\/\w+\/state\/any_on$/.test(c.address) && c.operator === 'eq' && ['true', 'false'].includes(c.value));
  if (!event || !changed || rest.length) return null;

  const [action] = rule.actions;
  const groupId = /^\/groups\/(\w+)\/action$/.exec(action.address)?.[1];
  const keys = Object.keys(action.body || {});
  if (!groupId || action.method !== 'PUT' || keys.length !== 1) return null;
  if (anyOn && anyOn.address !== `/groups/${groupId}/state/any_on`) return null;
  const { on, scene } = action.body;
  if (keys[0] === 'on' && typeof on === 'boolean') return { groupId, anyOn: anyOn?.value, on };
  if (keys[0] === 'scene' && typeof scene === 'string') return { groupId, anyOn: anyOn?.value, sceneId: scene };
  return null;
}

function parseButton(rules, sensorId, n) {
  const own = rulesForButton(rules, sensorId, n);
  if (!own.length) return { type: 'none' };
  const read = own.map((r) => readRule(r, sensorId, n));
  const custom = { type: 'custom' };
  if (read.includes(null)) return custom;

  if (read.length === 1 && read[0].anyOn === undefined) {
    const { groupId, sceneId, on } = read[0];
    if (sceneId) return { type: 'scene', groupId, sceneId };
    return { type: on ? 'on' : 'off', groupId };
  }
  if (read.length === 2) {
    const off = read.find((r) => r.anyOn === 'true');
    const on = read.find((r) => r.anyOn === 'false');
    if (off && on && off.groupId === on.groupId && off.on === false && (on.on === true || on.sceneId)) {
      return { type: 'toggle', groupId: off.groupId, ...(on.sceneId && { sceneId: on.sceneId }) };
    }
  }
  return custom;
}

const parse = (rules, sensorId) => BUTTONS.map((n) => ({ n, action: parseButton(rules, sensorId, n) }));

function buildRules(sensorId, n, { type, groupId, sceneId }) {
  if (type === 'none') return [];
  const rule = (suffix, body, anyOn) => ({
    name: `Tap ${sensorId} knapp ${n}${suffix}`,
    status: 'enabled',
    conditions: [
      { address: eventAddress(sensorId), operator: 'eq', value: CODES[n] },
      { address: `/sensors/${sensorId}/state/lastupdated`, operator: 'dx' },
      ...(anyOn ? [{ address: `/groups/${groupId}/state/any_on`, operator: 'eq', value: anyOn }] : []),
    ],
    actions: [{ address: `/groups/${groupId}/action`, method: 'PUT', body }],
  });
  if (type === 'toggle') {
    return [rule(' av', { on: false }, 'true'), rule(' på', sceneId ? { scene: sceneId } : { on: true }, 'false')];
  }
  return [rule('', type === 'scene' ? { scene: sceneId } : { on: type === 'on' })];
}

// Changes whenever something we could overwrite changes; counters do not count.
function revision(rules, links) {
  const data = {
    rules: rules
      .map(({ id, name, status, conditions, actions }) => ({ id, name, status, conditions, actions }))
      .sort((a, b) => a.id.localeCompare(b.id)),
    links: [...(links || [])].sort(),
  };
  return crypto.createHash('sha256').update(stable(data)).digest('hex').slice(0, 16);
}

module.exports = { BUTTONS, stable, isTiedTo, rulesForButton, parse, parseButton, buildRules, revision };
