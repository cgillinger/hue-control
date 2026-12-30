// A small stand-in for a Hue bridge (v1 + the bits of CLIP v2 we use), with
// invented sample data. Standalone: node test/mockBridge.js <port>
const https = require('https');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');

const BRIDGE_ID = 'ffee00fffe000000';
const APP_KEY = 'mock-app-key-0123456789';
const CODES = { 1: '34', 2: '16', 3: '17', 4: '18' };

// Throwaway certificate, made at run time so no key is ever committed.
function certificate() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mock-bridge-'));
  const key = path.join(dir, 'key.pem');
  const cert = path.join(dir, 'cert.pem');
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=mock', '-keyout', key, '-out', cert], { stdio: 'ignore' });
  const out = { key: fs.readFileSync(key), cert: fs.readFileSync(cert) };
  fs.rmSync(dir, { recursive: true });
  return out;
}

function sampleData() {
  const rules = {};
  const resourcelinks = {};
  let nextRule = 1;

  const rule = (sensor, n, group, body, anyOn) => {
    const id = String(nextRule++);
    rules[id] = {
      name: `${n}:`, status: 'enabled', recycle: true, owner: 'sample', timestriggered: 0,
      conditions: [
        { address: `/sensors/${sensor}/state/buttonevent`, operator: 'eq', value: CODES[n] },
        { address: `/sensors/${sensor}/state/lastupdated`, operator: 'dx' },
        ...(anyOn ? [{ address: `/groups/${group}/state/any_on`, operator: 'eq', value: anyOn }] : []),
      ],
      actions: [{ address: `/groups/${group}/action`, method: 'PUT', body }],
    };
    return id;
  };
  const toggle = (sensor, n, group, on = { on: true }) => [
    rule(sensor, n, group, { on: false }, 'true'),
    rule(sensor, n, group, on, 'false'),
  ];
  const link = (id, sensor, ruleIds, extra = []) => {
    resourcelinks[id] = {
      name: `Länk ${sensor}`, description: 'sample', type: 'Link', classid: 10001, recycle: false,
      links: [`/sensors/${sensor}`, ...ruleIds.map((r) => `/rules/${r}`), ...extra],
    };
  };

  link('1', '10', [
    ...toggle('10', 1, '1'),
    rule('10', 2, '1', { scene: 'sc-cosy' }),
    rule('10', 3, '1', { scene: 'sc-one' }),
    ...toggle('10', 4, '2', { scene: 'sc-film' }),
  ], ['/groups/1', '/groups/2', '/scenes/sc-cosy', '/scenes/sc-one', '/scenes/sc-film']);
  link('2', '11', [
    rule('11', 1, '0', { on: true }),
    rule('11', 2, '0', { on: true }),
    rule('11', 3, '0', { on: true }),
    ...toggle('11', 4, '0'),
  ]);
  const odd = rule('12', 2, '2', { on: true });
  rules[odd].actions.push({ address: '/groups/1/action', method: 'PUT', body: { on: true } });
  link('3', '12', [...toggle('12', 1, '2'), odd, rule('12', 3, '1', { on: false })], ['/groups/1', '/groups/2']);

  const taps = [['10', 'dev-tap-a', 'Tap Hallen'], ['11', 'dev-tap-b', 'Tap Entrén'], ['12', 'dev-tap-c', 'Tap Trappan']];
  const light = (name) => ({ name });
  return {
    nextRule,
    v1: {
      sensors: Object.fromEntries(taps.map(([s, , name]) => [s, {
        name, type: 'ZGPSwitch', modelid: 'ZGPSWITCH',
        state: { buttonevent: 34, lastupdated: '2026-01-02T03:04:05' },
      }])),
      rules,
      resourcelinks,
      lights: {
        1: light('Taklampan'), 2: light('Bänklampan'), 3: light('Fönsterlampan'), 4: light('Golvlampan'),
        5: light('Soffuttaget'),
      },
      groups: {
        1: { name: 'Köket', type: 'Room', lights: ['1', '2', '3'] },
        2: { name: 'Vardagsrummet', type: 'Room', lights: ['4', '5'] },
        3: { name: 'Läshörnan', type: 'Zone', lights: ['4'] },
      },
      scenes: {
        'sc-cosy': { name: 'Mys', type: 'GroupScene', group: '1', lights: ['1', '2', '3'] },
        'sc-one': { name: 'Mys', type: 'LightScene', lights: ['1'], locked: true },
        'sc-film': { name: 'Film', type: 'GroupScene', group: '2', lights: ['4', '5'] },
      },
    },
    v2: {
      device: taps.map(([s, id, name]) => ({
        id, id_v1: `/sensors/${s}`, metadata: { name }, product_data: { model_id: 'ZGPSWITCH' }, services: [],
      })),
      behavior_instance: [],
    },
  };
}

function createMock() {
  const mock = { data: sampleData(), writes: [], failures: [] };
  mock.reset = () => Object.assign(mock, { data: sampleData(), writes: [], failures: [] });
  // Answer the next matching request with a v1 error instead of performing it.
  mock.failNext = (method, pattern, { apply = false, skip = 0 } = {}) =>
    mock.failures.push({ method, pattern, apply, skip });

  function v1(req, url, body) {
    const [, , key, resource, id] = url.split('/');
    // Like the real thing, errors quote the address — here with the key in it.
    const error = (type, description) => [{ error: { type, address: url, description: `${description}, ${url}` } }];
    if (key !== APP_KEY) return error(1, 'unauthorized user');
    const failure = mock.failures.find((f) => f.method === req.method && f.pattern.test(url) && f.skip-- <= 0);
    if (failure) mock.failures.splice(mock.failures.indexOf(failure), 1);
    if (failure && !failure.apply) return error(901, 'internal error');

    const table = mock.data.v1[resource];
    if (!table) return error(3, 'resource not available');
    if (req.method === 'GET') return table;
    mock.writes.push({ method: req.method, resource, id, body });
    let result;
    if (req.method === 'POST') {
      const newId = String(resource === 'rules' ? mock.data.nextRule++ : Object.keys(table).length + 1);
      table[newId] = resource === 'rules' ? { timestriggered: 0, owner: 'sample', ...body } : body;
      result = [{ success: { id: newId } }];
    } else if (!table[id]) {
      return error(3, 'resource not available');
    } else if (req.method === 'DELETE') {
      delete table[id];
      result = [{ success: `/${resource}/${id} deleted` }];
    } else {
      const allowed = { rules: ['name', 'status', 'conditions', 'actions'], resourcelinks: ['name', 'description', 'links'] };
      const bad = Object.keys(body).find((k) => !allowed[resource]?.includes(k));
      if (bad) return error(8, `parameter, ${bad}, is not modifiable`);
      Object.assign(table[id], body);
      result = Object.keys(body).map((k) => ({ success: { [`/${resource}/${id}/${k}`]: body[k] } }));
    }
    return failure ? error(901, 'internal error') : result;
  }

  function v2(req, url, body) {
    const [type, id] = url.slice('/clip/v2/resource/'.length).split('/');
    if (req.headers['hue-application-key'] !== APP_KEY) return [403, {}];
    const list = mock.data.v2[type] || [];
    const failure = mock.failures.find((f) => f.method === req.method && f.pattern.test(url) && f.skip-- <= 0);
    if (failure) {
      mock.failures.splice(mock.failures.indexOf(failure), 1);
      return [500, { errors: [{ description: 'internal error' }] }];
    }
    // Light state is kept, so a test can read back what a command did.
    if (req.method === 'PUT' && (type === 'light' || type === 'grouped_light')) {
      const item = list.find((d) => d.id === id);
      if (!item) return [404, { errors: [{ description: 'not found' }] }];
      for (const [field, value] of Object.entries(body)) item[field] = { ...item[field], ...value };
      mock.writes.push({ method: 'PUT', resource: type, id, body });
    }
    if (req.method === 'PUT' && type === 'device') {
      const device = list.find((d) => d.id === id);
      if (!device) return [404, { errors: [{ description: 'not found' }] }];
      Object.assign(device.metadata, body.metadata);
      mock.writes.push({ method: 'PUT', resource: 'device', id, body });
    }
    return [200, { errors: [], data: list }];
  }

  mock.start = (port = 0) => new Promise((resolve) => {
    mock.server = https.createServer(certificate(), (req, res) => {
      let chunks = '';
      req.on('data', (c) => (chunks += c));
      req.on('end', () => {
        const body = chunks ? JSON.parse(chunks) : null;
        let status = 200;
        let out;
        if (req.url === '/api/config') out = { bridgeid: BRIDGE_ID };
        else if (req.url.startsWith('/clip/')) [status, out] = v2(req, req.url, body);
        else out = v1(req, req.url, body);
        res.writeHead(status, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify(out));
      });
    });
    mock.server.listen(port, '127.0.0.1', () => resolve(mock.server.address().port));
  });
  mock.stop = () => {
    mock.server.closeAllConnections();
    mock.server.close();
  };
  return mock;
}

module.exports = { createMock, BRIDGE_ID, APP_KEY };

// `node --test` also executes this file, without a port: do nothing then.
if (require.main === module && process.argv[2]) {
  createMock().start(Number(process.argv[2])).then((port) => console.log(`Mock bridge on 127.0.0.1:${port}`));
}
