/**
 * Single place where every thrown/rejected error in the app ends up.
 * Distinguishes "CognoDB is unreachable" (503, safe generic message) from
 * everything else (500, actual message) so the frontend can tell those apart
 * and show a proper "database offline" empty state instead of a raw crash.
 */
function isDatabaseUnavailable(err) {
  const code = err && err.code;
  const msg = (err && err.message) || '';
  return (
    code === 'ServiceUnavailable' ||
    code === 'SessionExpired' ||
    /ECONNREFUSED|ENOTFOUND|ServiceUnavailable|Could not perform discovery/i.test(msg)
  );
}

// eslint-disable-next-line no-unused-vars
function errorHandler(err, req, res, next) {
  console.error('[error]', err);

  if (isDatabaseUnavailable(err)) {
    return res.status(503).json({
      error: 'database_unreachable',
      message: 'Could not reach CognoDB. Check that your instance is running and your .env credentials are correct.',
    });
  }

  const status = err.status || 400;
  res.status(status).json({ error: 'request_failed', message: err.message || 'Something went wrong.' });
}

module.exports = errorHandler;
