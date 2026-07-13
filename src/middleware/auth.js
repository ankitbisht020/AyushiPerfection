const ApiError = require('../utils/ApiError');

/**
 * Assumption: full auth (JWT/sessions) is out of scope for this
 * assignment. A user is identified by an `x-user-id` header, which is
 * enough to demonstrate per-user cart isolation and the "unauthorized
 * user" edge case. Swapping this for real JWT auth would only mean
 * changing this one middleware — routes/services already treat userId
 * as an opaque identifier.
 */
function requireUser(req, res, next) {
  const userId = req.header('x-user-id');
  if (!userId || !userId.trim()) {
    return next(new ApiError(401, 'Missing x-user-id header'));
  }
  req.userId = userId.trim();
  next();
}

module.exports = requireUser;
