const fs = require('fs');
const os = require('os');
const path = require('path');

// Point the app at a throwaway database. Must run before anything requires db.
function useTempDb() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hue-control-test-'));
  process.env.DB_PATH = path.join(dir, 'test.db');
  process.env.JWT_SECRET = 'test-secret';
  return dir;
}

module.exports = { useTempDb };
