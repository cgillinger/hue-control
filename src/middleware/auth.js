const jwt = require('jsonwebtoken');

function authenticate(req, res, next) {
  const token = req.cookies?.hue_token;
  if (!token) {
    return res.status(401).json({ error: 'Inte inloggad' });
  }
  try {
    req.user = jwt.verify(token, process.env.JWT_SECRET);
    next();
  } catch {
    res.status(401).json({ error: 'Ogiltig session' });
  }
}

function requireAdmin(req, res, next) {
  if (req.user?.role !== 'admin') {
    return res.status(403).json({ error: 'Kräver admin-behörighet' });
  }
  next();
}

module.exports = { authenticate, requireAdmin };
