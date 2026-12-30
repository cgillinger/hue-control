const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const version = require('../src/version');

test('the page, the worker and the API agree on a build taken from the files', () => {
  assert.match(version.build, /^[0-9a-f]{8}$/);
  assert.ok(version.page.includes(`name="app-build" content="${version.build}"`));
  assert.ok(version.worker.includes(`hue-shell-${version.build}`));
  assert.ok(!/__[A-Z]+__/.test(version.page + version.worker));
});

test('the offline shell holds every script the app imports, and not the test page', () => {
  const root = path.join(__dirname, '..', 'public');
  for (const url of version.shell) if (url !== '/') assert.ok(fs.existsSync(path.join(root, url)), url);
  for (const url of ['/', '/js/app.js', '/js/update.js', '/js/views/effects.js', '/css/base.css']) assert.ok(version.shell.includes(url), url);
  assert.ok(!version.shell.some((u) => u.includes('mictest') || u === '/sw.js'));
});
