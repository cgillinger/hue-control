const express = require('express');
const editor = require('../tapEditor');
const { authenticate, requireAdmin } = require('../middleware/auth');
const { wrap } = require('../async');
const { sendErr } = require('../sendErr');

const router = express.Router();
router.use(authenticate, requireAdmin);

const answer = (job) => wrap(async (req, res) => {
  try {
    res.json(await job(req));
  } catch (err) {
    sendErr(res, err);
  }
});

router.get('/', answer(() => editor.list()));

router.put('/:id/buttons/:n', (req, res, next) => {
  if (!['1', '2', '3', '4'].includes(req.params.n)) return res.status(404).json({ error: 'Knappen finns inte' });
  next();
}, answer((req) => editor.setButton(req.params.id, Number(req.params.n), req.body || {})));

router.put('/:id/name', answer((req) => editor.rename(req.params.id, req.body?.name)));
router.post('/:id/restore', answer((req) => editor.restore(req.params.id, req.body || {})));

module.exports = router;
