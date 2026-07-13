// Express 4 does not forward rejected promises from async route handlers
// to the error middleware automatically; this wrapper does that so every
// ApiError thrown inside an async handler still reaches errorHandler.js.
function asyncHandler(fn) {
  return (req, res, next) => fn(req, res, next).catch(next);
}

module.exports = asyncHandler;
