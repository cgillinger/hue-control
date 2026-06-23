require('dotenv').config();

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

app.use(helmet());
app.use(cors());
app.use(cookieParser());
app.use(express.json());

app.use('/api/auth', authRoutes);
app.use('/api/users', userRoutes);
app.use('/api/hue', hueRoutes);
app.use('/api/schedules', scheduleRoutes);

const PORT = process.env.PORT || 3080;
app.listen(PORT, () => {
  console.log(`Server listening on port ${PORT}`);
  scheduler.start();
});
