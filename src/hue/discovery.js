const https = require('https');
const { Bonjour } = require('bonjour-service');

// Find Hue bridges on the network. Two independent methods are used so discovery
// keeps working even if one is unavailable:
//   1. mDNS (_hue._tcp) — works fully offline on the LAN, our primary method.
//   2. Cloud broker (discovery.meethue.com) — fallback; needs internet, returns
//      the bridge's internal LAN IP keyed on the caller's public IP.
//
// Per Hue's guidance, discovery should only run on first install or when a known
// bridge has become unreachable (e.g. its IP changed) — not on every request.

function mdnsDiscover(timeout = 4000) {
  return new Promise((resolve) => {
    const bonjour = new Bonjour();
    const found = new Map();
    const browser = bonjour.find({ type: 'hue' }, (svc) => {
      const ip = (svc.addresses || []).find((a) => a.includes('.'));
      const id = svc.txt?.bridgeid?.toLowerCase();
      if (ip && id) found.set(id, { id, ip, port: svc.port || 443, source: 'mdns' });
    });
    setTimeout(() => {
      try {
        browser.stop();
      } catch {
        /* ignore */
      }
      bonjour.destroy();
      resolve([...found.values()]);
    }, timeout);
  });
}

function cloudDiscover(timeout = 6000) {
  return new Promise((resolve) => {
    const req = https.get('https://discovery.meethue.com', { timeout }, (res) => {
      let d = '';
      res.on('data', (c) => (d += c));
      res.on('end', () => {
        try {
          const arr = JSON.parse(d);
          resolve(
            arr.map((b) => ({
              id: String(b.id).toLowerCase(),
              ip: b.internalipaddress,
              port: b.port || 443,
              source: 'cloud',
            }))
          );
        } catch {
          resolve([]);
        }
      });
    });
    req.on('timeout', () => {
      req.destroy();
      resolve([]);
    });
    req.on('error', () => resolve([]));
  });
}

// Merge results from both methods, preferring mDNS (offline-capable).
async function discover() {
  const byId = new Map();
  const [mdns, cloud] = await Promise.all([mdnsDiscover(), cloudDiscover()]);
  for (const list of [mdns, cloud]) {
    for (const b of list) if (!byId.has(b.id)) byId.set(b.id, b);
  }
  return [...byId.values()];
}

module.exports = { discover, mdnsDiscover, cloudDiscover };
