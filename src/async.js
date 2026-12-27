// Express 4 does not catch rejections from async handlers; an uncaught one
// would otherwise become an unhandled rejection and kill the process.
const wrap = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);

module.exports = { wrap };
