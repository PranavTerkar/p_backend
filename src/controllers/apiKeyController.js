const apiKeyService = require("../services/apiKeyService");

const createApiKey = async (req, res) => {
  const { organizationId, name } = req.body;
  if (!organizationId) {
    return res.status(400).json({ message: "organizationId is required" });
  }

  try {
    const apiKey = await apiKeyService.createApiKey({
      organizationId,
      name,
      requestingUserId: req.user.id,
    });
    res.status(201).json(apiKey);
  } catch (err) {
    res.status(err.status || 500).json({ message: err.message });
  }
};

module.exports = { createApiKey };
