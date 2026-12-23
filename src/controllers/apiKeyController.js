const apiKeyService = require("../services/apiKeyService");
const isUuid = require("../utils/isUuid");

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

const listApiKeys = async (req, res) => {
  const { organizationId } = req.query;
  if (!isUuid(organizationId)) {
    return res.status(400).json({ message: "A valid organizationId is required" });
  }

  try {
    res.json(await apiKeyService.listApiKeys({ organizationId, requestingUserId: req.user.id }));
  } catch (err) {
    res.status(err.status || 500).json({ message: err.message });
  }
};

const revokeApiKey = async (req, res) => {
  const { id } = req.params;
  if (!isUuid(id)) {
    return res.status(400).json({ message: "Invalid API key id" });
  }

  try {
    await apiKeyService.revokeApiKey({ id, requestingUserId: req.user.id });
    res.status(204).end();
  } catch (err) {
    res.status(err.status || 500).json({ message: err.message });
  }
};

module.exports = { createApiKey, listApiKeys, revokeApiKey };
