const jwt = require('jsonwebtoken');
const db = require('../db');

// The token only proves who signed in. Name and role are read from the database
// on every request, so removing a user or changing their role takes effect at
// once instead of when the 7-day token expires.
function authenticate(req, res, next) {
  const token = req.cookies?.hue_token;
  if (!token) {
    return res.status(401).json({ error: 'Inte inloggad' });
  }
  let claims;
  try {
    claims = jwt.verify(token, process.env.JWT_SECRET);
  } catch {
    return res.status(401).json({ error: 'Ogiltig session' });
  }
  const user = db.prepare('SELECT id, name, role, dimmers FROM users WHERE id = ?').get(claims.id);
  if (!user) {
    return res.status(401).json({ error: 'Ogiltig session' });
  }
  req.user = user;
  next();
}

function requireAdmin(req, res, next) {
  if (req.user?.role !== 'admin') {
    return res.status(403).json({ error: 'Kräver admin-behörighet' });
  }
  next();
}

module.exports = { authenticate, requireAdmin };
