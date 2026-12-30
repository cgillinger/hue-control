const test = require('node:test');
const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const https = require('node:https');
const net = require('node:net');
const path = require('node:path');
const dir = require('./helpers').useTempDb();

const cert = path.join(dir, 'cert.pem');
const key = path.join(dir, 'key.pem');

const freePort = () =>
  new Promise((resolve) => {
    const s = net.createServer().listen(0, () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });

// Start the real server and wait until the expected lines have been printed.
async function start(t, env, expected) {
  const port = await freePort();
  const httpsPort = await freePort();
  const child = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(port), HTTPS_PORT: String(httpsPort), DB_PATH: path.join(dir, `${port}.db`), ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  t.after(() => child.kill());
  let output = '';
  await new Promise((resolve, reject) => {
    const seen = (d) => {
      output += d;
      if (expected.every((e) => output.includes(e))) resolve();
    };
    child.stdout.on('data', seen);
    child.stderr.on('data', seen);
    child.on('exit', (code) => reject(new Error(`server exited early (${code}): ${output}`)));
  });
  return { port, httpsPort };
}

const getHttps = (port) =>
  new Promise((resolve, reject) => {
    https.get({ port, host: '127.0.0.1', path: '/healthz', rejectUnauthorized: false, agent: false }, (res) => {
      res.resume();
      resolve(res);
    }).on('error', reject);
  });

test('HTTPS answers next to HTTP when a certificate is set', async (t) => {
  execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1',
    '-subj', '/CN=localhost', '-keyout', key, '-out', cert], { stdio: 'ignore' });
  const { port, httpsPort } = await start(t, { TLS_CERT: cert, TLS_KEY: key }, ['listening', 'HTTPS on port']);
  const res = await getHttps(httpsPort);
  assert.equal(res.statusCode, 200);
  assert.equal(res.headers['strict-transport-security'], undefined);
  assert.equal((await fetch(`http://127.0.0.1:${port}/healthz`)).status, 200);
});

test('an unreadable certificate leaves HTTP working', async (t) => {
  const missing = path.join(dir, 'missing.pem');
  const { port } = await start(t, { TLS_CERT: missing, TLS_KEY: missing }, ['listening', 'HTTPS startades inte']);
  assert.equal((await fetch(`http://127.0.0.1:${port}/healthz`)).status, 200);
});
