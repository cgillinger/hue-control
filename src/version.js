const crypto = require('crypto');
const fs = require('fs');
const path = require('path');

// The version of the frontend, worked out from the files themselves when the
// server starts, so that nobody has to remember to raise a number. Open apps
// compare it with their own and reload when it has changed.
const ROOT = path.join(__dirname, '..', 'public');
const SHELL_TYPES = new Set(['.html', '.css', '.js', '.webmanifest', '.svg']);
const NOT_SHELL = new Set(['/sw.js', '/mictest.html', '/js/mictest.js']);

function filesIn(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.name.startsWith('.') || entry.name.startsWith('@')) return []; // NAS thumbnails
    return entry.isDirectory() ? filesIn(full) : [full];
  }).sort();
}

const urlOf = (file) => `/${path.relative(ROOT, file).split(path.sep).join('/')}`;
const files = filesIn(ROOT);

const hash = crypto.createHash('sha256');
for (const file of files) hash.update(urlOf(file)).update(fs.readFileSync(file));
const build = hash.digest('hex').slice(0, 8);
const version = require('../package.json').version;

// What the service worker keeps for offline use.
const shell = ['/', ...files.map(urlOf).filter((u) => SHELL_TYPES.has(path.extname(u)) && !NOT_SHELL.has(u))];

const fill = (name) => fs.readFileSync(path.join(ROOT, name), 'utf8')
  .replaceAll('__BUILD__', build)
  .replaceAll('__VERSION__', version)
  .replace("['__SHELL__']", JSON.stringify(shell));

module.exports = { build, version, shell, page: fill('index.html'), worker: fill('sw.js') };
