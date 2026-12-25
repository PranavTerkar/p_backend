const http = require("node:http");
const https = require("node:https");
const { resolveEndpointUrl } = require("../utils/endpointUrl");

const TIMEOUT_MS = Number(process.env.WEBHOOK_TIMEOUT_MS || 10000);

// Sends one webhook. Never throws: every outcome is a result to record.
//
// The host is resolved and checked again on every send, and the connection goes
// to exactly the addresses that were checked. Otherwise a customer could save a
// harmless host and then point its DNS at our network.
const send = async ({ url, headers, body, timeoutMs = TIMEOUT_MS }) => {
  let target;
  try {
    target = await resolveEndpointUrl(url);
  } catch (err) {
    return { error: err.message, retryable: err.code === "HOST_NOT_FOUND" };
  }

  return new Promise((resolve) => {
    const options = {
      method: "POST",
      agent: false,
      headers: { ...headers, "Content-Length": Buffer.byteLength(body) },
      signal: AbortSignal.timeout(timeoutMs),
    };
    if (target.addresses) {
      options.lookup = (_hostname, { all }, callback) =>
        all
          ? callback(null, target.addresses)
          : callback(null, target.addresses[0].address, target.addresses[0].family);
    }

    const client = target.url.protocol === "http:" ? http : https;
    // Node's client does not follow redirects, which is what we want here.
    const req = client.request(target.url, options, (res) => {
      // Only the status matters. The body is thrown away unread, because it can
      // be endless and can contain the customer's private data.
      resolve({ httpStatus: res.statusCode, retryAfter: res.headers["retry-after"] });
      res.on("error", () => {});
      res.destroy();
    });
    req.on("error", (err) => {
      const timedOut = err.name === "AbortError" || err.name === "TimeoutError";
      resolve({
        error: timedOut ? `No response within ${timeoutMs / 1000} seconds` : `Connection failed (${err.code || err.message})`,
        retryable: true,
      });
    });
    req.end(body);
  });
};

module.exports = { send, TIMEOUT_MS };
