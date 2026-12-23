const crypto = require("crypto");

const VERSION = "v1";

const loadKey = () => {
  const raw = process.env.ENDPOINT_SECRET_KEY || "";
  return /^[0-9a-f]{64}$/i.test(raw) ? Buffer.from(raw, "hex") : null;
};

const isConfigured = () => loadKey() !== null;

const requireKey = () => {
  const key = loadKey();
  if (!key) {
    // The detail is for whoever runs the server; customers only see that it is unavailable.
    console.error("ENDPOINT_SECRET_KEY must be 64 hex characters. Generate one with: openssl rand -hex 32");
    const err = new Error("Endpoint signing secrets are temporarily unavailable");
    err.status = 503;
    throw err;
  }
  return key;
};

// AES-256-GCM. `context` (the endpoint id) is authenticated along with the
// secret, so a ciphertext copied onto another endpoint's row will not decrypt.
const encrypt = (plaintext, context) => {
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", requireKey(), iv);
  cipher.setAAD(Buffer.from(context));
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return [VERSION, iv, cipher.getAuthTag(), ciphertext]
    .map((part) => (Buffer.isBuffer(part) ? part.toString("base64url") : part))
    .join(".");
};

const decrypt = (box, context) => {
  const [version, iv, tag, ciphertext] = box.split(".");
  if (version !== VERSION) throw new Error("Unknown secret format");
  const decipher = crypto.createDecipheriv("aes-256-gcm", requireKey(), Buffer.from(iv, "base64url"), {
    authTagLength: 16,
  });
  decipher.setAAD(Buffer.from(context));
  decipher.setAuthTag(Buffer.from(tag, "base64url"));
  return Buffer.concat([decipher.update(Buffer.from(ciphertext, "base64url")), decipher.final()]).toString("utf8");
};

module.exports = { encrypt, decrypt, isConfigured };
