require('dotenv').config();

const path = require('path');
const express = require('express');
const helmet = require('helmet');
const cookieParser = require('cookie-parser');

if (!process.env.JWT_SECRET) {
  console.error('JWT_SECRET saknas — sätt den i .env (t.ex. openssl rand -hex 32)');
  process.exit(1);
}
if (process.env.JWT_SECRET === 'change-me-to-random-string') {
  console.warn('VARNING: JWT_SECRET är exempelvärdet från .env.example — byt till en slumpad sträng');
}

const authRoutes = require('./src/routes/auth');
const userRoutes = require('./src/routes/users');
const hueRoutes = require('./src/routes/hue');
const scheduleRoutes = require('./src/routes/schedules');
const switchRoutes = require('./src/routes/switches');
const lampRoutes = require('./src/routes/lamps');
const finder = require('./src/finder');
const contactLog = require('./src/contactLog');
const scheduler = require('./src/scheduler');
const db = require('./src/db');

const app = express();

// Keep helmet's protections but drop upgrade-insecure-requests — this app is
// served over plain HTTP on the LAN, and forcing HTTPS would break asset loads.
app.use(
  helmet({
    contentSecurityPolicy: {
      useDefaults: true,
      directives: { upgradeInsecureRequests: null },
    },
  })
);
// No CORS headers: the frontend is served from this same origin, and no other
// site has any business calling the API.
app.use(cookieParser());
app.use(express.json({ limit: '100kb' }));

// Liveness probe for the container healthcheck.
app.get('/healthz', (req, res) => res.json({ ok: true }));

app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/hue', hueRoutes);
app.use('/api/schedules', scheduleRoutes);
app.use('/api/switches', switchRoutes);
app.use('/api/lamps', lampRoutes);
app.use('/api', (req, res) => res.status(404).json({ error: 'Finns inte' }));

// Static PWA frontend, with an SPA fallback for page navigations only (so a
// missing asset 404s instead of silently returning the HTML shell).
app.use(express.static(path.join(__dirname, 'public')));
app.get(/^(?!\/api).*/, (req, res, next) => {
  if (!req.accepts('html')) return next();
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

// Last stop for anything a handler threw: answer in JSON and keep running.
app.use((err, req, res, next) => {
  if (res.headersSent) return next(err);
  if (err.type === 'entity.parse.failed') return res.status(400).json({ error: 'Ogiltig JSON' });
  if (err.type === 'entity.too.large') return res.status(413).json({ error: 'För stor förfrågan' });
  console.error(`${req.method} ${req.originalUrl} misslyckades:`, err);
  res.status(500).json({ error: 'Internt fel' });
});

// A stray rejection (e.g. in a background task) must not take the app down.
process.on('unhandledRejection', (reason) => {
  console.error('Ohanterat fel:', reason);
});

const PORT = process.env.PORT || 3080;
const server = app.listen(PORT, () => {
  console.log(`Server listening on port ${PORT}`);
  scheduler.start();
  contactLog.start();
});

async function shutdown() {
  setTimeout(() => process.exit(0), 5000).unref(); // open keep-alive connections
  scheduler.stop();
  contactLog.stop();
  await finder.stopAll(); // do not leave a lamp in the wrong state
  server.close(() => {
    db.close();
    process.exit(0);
  });
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
