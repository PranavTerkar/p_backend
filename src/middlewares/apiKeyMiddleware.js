const apiKeyService = require("../services/apiKeyService");

// Authenticates /v1/* requests and identifies the tenant in one step: an
// API key belongs to exactly one organization, so a valid key IS the
// tenant identification (see docs/api.md — this is the machine-to-machine
// counterpart to the dashboard's JWT auth in authMiddleware.js).
module.exports = async (req, res, next) => {
  const header = req.headers.authorization;
  if (!header || !header.startsWith("Bearer ")) {
    return res.status(401).json({ message: "Missing or malformed Authorization header" });
  }

  const rawKey = header.split(" ")[1];

  try {
    const apiKey = await apiKeyService.authenticate(rawKey);
    if (!apiKey) {
      return res.status(401).json({ message: "Invalid API key" });
    }

    req.apiKeyId = apiKey.id;
    req.organizationId = apiKey.organization_id;
    next();
  } catch (err) {
    res.status(503).json({ message: "Authentication temporarily unavailable" });
  }
};
