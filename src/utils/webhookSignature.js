const crypto = require("crypto");

// Signs "<timestamp>.<body>", so a captured request can't be replayed later with
// a fresh timestamp. During a secret rotation there is one signature per valid
// secret, and the customer accepts the request if any of them matches.
const sign = ({ secrets, timestamp, body }) =>
  secrets
    .map((secret) => `v1=${crypto.createHmac("sha256", secret).update(`${timestamp}.${body}`).digest("hex")}`)
    .join(",");

module.exports = { sign };
