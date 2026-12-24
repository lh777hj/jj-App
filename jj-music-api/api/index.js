'use strict';
let handler;
let loadError;
try {
  const { createHandler } = require('../src/app');
  handler = createHandler();
} catch (error) {
  loadError = error;
}
module.exports = async (req, res) => {
  if (loadError) {
    res.statusCode = 500;
    res.setHeader('Content-Type', 'application/json; charset=utf-8');
    return res.end(JSON.stringify({ ok: false, error: { code: 'LOAD_ERROR', message: String(loadError.message || loadError).slice(0, 300) } }));
  }
  return handler(req, res);
};
