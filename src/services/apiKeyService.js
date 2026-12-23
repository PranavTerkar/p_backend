const crypto = require("crypto");
const apiKeySchema = require("../models/apiKeySchema");
const organizationSchema = require("../models/organizationSchema");

const KEY_PREFIX = "dfk";

// API keys are high-entropy random secrets, not human passwords — a fast
// SHA-256 hash is the correct tool here, not bcrypt (which is deliberately
// slow to resist guessing low-entropy passwords, a cost we'd otherwise pay
// on every single /v1 request for no benefit).
const hashKey = (rawKey) => crypto.createHash("sha256").update(rawKey).digest("hex");

const generateRawKey = () => `${KEY_PREFIX}_${crypto.randomBytes(24).toString("base64url")}`;

const requireMembership = async ({ organizationId, requestingUserId }) => {
  const isMember = await organizationSchema.isMember({ organizationId, userId: requestingUserId });
  if (!isMember) {
    const err = new Error("You do not have access to this organization");
    err.status = 403;
    throw err;
  }
};

const createApiKey = async ({ organizationId, name, requestingUserId }) => {
  if (!name || !name.trim()) {
    const err = new Error("name is required");
    err.status = 400;
    throw err;
  }

  await requireMembership({ organizationId, requestingUserId });

  const rawKey = generateRawKey();
  const record = await apiKeySchema.create({
    organizationId,
    name: name.trim(),
    keyHash: hashKey(rawKey),
  });

  // The raw key is returned exactly once, here — it is never recoverable
  // again (see docs/database.md: only key_hash is stored).
  return { ...record, key: rawKey };
};

const listApiKeys = async ({ organizationId, requestingUserId }) => {
  await requireMembership({ organizationId, requestingUserId });
  return apiKeySchema.listByOrganization(organizationId);
};

const revokeApiKey = async ({ id, requestingUserId }) => {
  const revoked = await apiKeySchema.revokeForMember({ id, userId: requestingUserId });
  if (!revoked) {
    const err = new Error("API key not found");
    err.status = 404;
    throw err;
  }
};

const authenticate = async (rawKey) => {
  const record = await apiKeySchema.findActiveByHash(hashKey(rawKey));
  if (!record) return null;

  apiKeySchema.touchLastUsed(record.id).catch((err) => {
    console.error("Failed to update api_keys.last_used_at:", err.message);
  });

  return record;
};

module.exports = { createApiKey, listApiKeys, revokeApiKey, authenticate };
