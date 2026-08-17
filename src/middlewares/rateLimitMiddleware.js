const rateLimitService = require("../services/rateLimitService");

module.exports = async (req, res, next) => {
  try {
    await rateLimitService.checkRateLimit(req.apiKeyId);
    next();
  } catch (err) {
    if (err.retryAfter) {
      res.set("Retry-After", String(err.retryAfter));
    }
    res.status(err.status || 500).json({ message: err.message });
  }
};
