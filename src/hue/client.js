const https = require('https');

// Low-level HTTPS client for talking to a Hue bridge.
//
// The bridge serves the CLIP API v2 over HTTPS only, presenting a self-signed
// certificate (CN = bridge id). Since we always connect to a known bridge by IP
// on the trusted LAN, we skip CA validation rather than pinning the Hue root CA.
//
// Connections are kept alive and reused: a TLS handshake is by far the slowest
// part of a call to the bridge, and it only serves a few connections at a time.
const agent = new https.Agent({ keepAlive: true, maxSockets: 3, rejectUnauthorized: false });

function request(ip, opts = {}) {
  const { method = 'GET', path, headers = {}, body, timeout = 5000, retried = false } = opts;
  return new Promise((resolve, reject) => {
    const data = body ? JSON.stringify(body) : null;
    const req = https.request(
      {
        host: ip,
        // Overridable so tests can stand up a mock bridge on an unprivileged port.
        port: Number(process.env.HUE_BRIDGE_PORT) || 443,
        method,
        path,
        // A POST gets its own connection: on a reused one we could not tell
        // whether a failed request was processed, and re-sending would duplicate.
        agent: method === 'POST' ? false : agent,
        rejectUnauthorized: false,
        headers: {
          'Content-Type': 'application/json',
          ...headers,
          ...(data ? { 'Content-Length': Buffer.byteLength(data) } : {}),
        },
        timeout,
      },
      (res) => {
        let chunks = '';
        res.on('data', (c) => (chunks += c));
        res.on('end', () => {
          let parsed = chunks;
          try {
            parsed = chunks ? JSON.parse(chunks) : null;
          } catch {
            /* leave as raw text */
          }
          resolve({ status: res.statusCode, body: parsed });
        });
      }
    );
    req.on('timeout', () => req.destroy(new Error('Timeout mot bryggan')));
    req.on('error', (err) => {
      // The bridge may have closed an idle kept-alive socket just as we reused
      // it. Nothing was processed, so one retry on a fresh socket is safe.
      const stale = req.reusedSocket && (err.code === 'ECONNRESET' || err.code === 'EPIPE');
      if (stale && !retried) return resolve(request(ip, { ...opts, retried: true }));
      reject(err);
    });
    if (data) req.write(data);
    req.end();
  });
}

// Pair with the bridge. The user must press the physical link button first;
// otherwise the bridge replies with error type 101.
async function pair(ip, { appName = 'hue-control', instance = 'synology' } = {}) {
  const { body } = await request(ip, {
    method: 'POST',
    path: '/api',
    body: { devicetype: `${appName}#${instance}`, generateclientkey: true },
  });
  const entry = Array.isArray(body) ? body[0] : null;
  if (entry?.success) {
    return { appKey: entry.success.username, clientKey: entry.success.clientkey };
  }
  if (entry?.error?.type === 101) {
    const e = new Error('Tryck på länkknappen på bryggan och försök igen inom 30 sekunder');
    e.code = 'LINK_BUTTON';
    throw e;
  }
  throw new Error(entry?.error?.description || 'Okänt fel vid parning mot bryggan');
}

// Unauthenticated reachability + identity probe (v1 config returns bridgeid).
async function probe(ip, timeout = 2500) {
  try {
    const { status, body } = await request(ip, { path: '/api/config', timeout });
    if (status === 200 && body?.bridgeid) return { bridgeid: body.bridgeid.toLowerCase() };
  } catch {
    /* unreachable */
  }
  return null;
}

// Authenticated CLIP v2 resource call.
function clip(ip, appKey, resourcePath, { method = 'GET', body } = {}) {
  return request(ip, {
    method,
    path: `/clip/v2/resource${resourcePath}`,
    headers: { 'hue-application-key': appKey },
    body,
  });
}

// Legacy v1 call. The app key is part of the URL, so never log or echo the path.
function v1(ip, appKey, resourcePath, { method = 'GET', body } = {}) {
  return request(ip, { method, path: `/api/${appKey}${resourcePath}`, body });
}

module.exports = { request, pair, probe, clip, v1 };
