require('dotenv').config();

const path = require('path');
const express = require('express');
const helmet = require('helmet');
const cors = require('cors');
const cookieParser = require('cookie-parser');

const authRoutes = require('./src/routes/auth');
const userRoutes = require('./src/routes/users');
const hueRoutes = require('./src/routes/hue');
const scheduleRoutes = require('./src/routes/schedules');
const scheduler = require('./src/scheduler');
require('./src/db');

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
app.use(cors());
app.use(cookieParser());
app.use(express.json());

app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/hue', hueRoutes);
app.use('/api/schedules', scheduleRoutes);

// Static PWA frontend, with an SPA fallback for page navigations only (so a
// missing asset 404s instead of silently returning the HTML shell).
app.use(express.static(path.join(__dirname, 'public')));
app.get(/^(?!\/api).*/, (req, res, next) => {
  if (!req.accepts('html')) return next();
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

const PORT = process.env.PORT || 3080;
app.listen(PORT, () => {
  console.log(`Server listening on port ${PORT}`);
  scheduler.start();
});
