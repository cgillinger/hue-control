// Maps error codes from the bridge and editor layers to HTTP answers.
// A rejected bridge key is 502, not 401: 401 is reserved for "not signed in to
// this app", which the frontend answers by showing the sign-in screen.
const STATUS = {
  NO_BRIDGE: 409,
  UNREACHABLE: 503,
  UNAUTHORIZED: 502,
  LINK_BUTTON: 428,
  CHANGED: 409,
  MANAGED_ELSEWHERE: 409,
  CUSTOM: 409,
  BUSY: 409,
  EXISTS: 409,
  NOT_FOUND: 404,
  INVALID: 400,
};

function sendErr(res, err) {
  res.status(STATUS[err.code] || 500).json({ error: err.message, code: err.code, rolledBack: err.rolledBack });
}

module.exports = { sendErr };
