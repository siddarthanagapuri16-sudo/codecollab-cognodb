/**
 * Express does not automatically catch rejected promises from async route
 * handlers — an unhandled rejection would just hang the request. Wrapping
 * every controller in this forwards any thrown/rejected error to
 * `errorHandler.js` via `next(err)` instead of repeating try/catch everywhere.
 */
module.exports = function asyncHandler(fn) {
  return function wrapped(req, res, next) {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
};
