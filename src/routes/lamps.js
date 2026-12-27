const express = require('express');
const lamps = require('../lamps');
const contactLog = require('../contactLog');
const { authenticate, requireAdmin } = require('../middleware/auth');
const { wrap } = require('../async');
const { sendErr } = require('../sendErr');

const router = express.Router();
router.use(authenticate, requireAdmin);

const answer = (job, code = 200) => wrap(async (req, res) => {
  try {
    res.status(code).json(await job(req));
  } catch (err) {
    sendErr(res, err);
  }
});

router.get('/', answer(() => lamps.list()));
router.get('/search', answer(() => lamps.status()));
router.post('/', answer((req) => lamps.add(req.body || {}), 202));
router.get('/:id/history', answer((req) => contactLog.history(req.params.id)));
router.delete('/:id', answer(async (req) => {
  await lamps.remove(req.params.id);
  return { ok: true };
}));

module.exports = router;
