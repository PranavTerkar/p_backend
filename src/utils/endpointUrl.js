const dns = require("node:dns/promises");
const net = require("node:net");

const MAX_LENGTH = 2048;
const DNS_TIMEOUT_MS = 5000;

const blockedV4 = new net.BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16], // link-local, including cloud metadata services
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 4],
  ["240.0.0.0", 4],
]) {
  blockedV4.addSubnet(address, prefix, "ipv4");
}

// For IPv6 only the global unicast range is allowed, minus the parts of it that
// are reserved or that embed an IPv4 address. Everything else (loopback,
// private, link-local, IPv4-mapped) falls outside and is refused.
const globalV6 = new net.BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");
const blockedV6 = new net.BlockList();
for (const [address, prefix] of [
  ["2001::", 23],
  ["2001:db8::", 32],
  ["2002::", 16],
  ["3fff::", 20],
]) {
  blockedV6.addSubnet(address, prefix, "ipv6");
}

const isPublicAddress = (address) => {
  const family = net.isIP(address);
  if (family === 4) return !blockedV4.check(address, "ipv4");
  if (family === 6) return globalV6.check(address, "ipv6") && !blockedV6.check(address, "ipv6");
  return false;
};

const invalid = (message, code) => {
  const err = new Error(message);
  err.status = 400;
  err.code = code;
  return err;
};

const lookupAll = async (hostname) => {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("DNS lookup timed out")), DNS_TIMEOUT_MS);
  });
  try {
    return await Promise.race([dns.lookup(hostname, { all: true }), timeout]);
  } finally {
    clearTimeout(timer);
  }
};

// Customers choose where DevFlow sends requests, so without this check they
// could point it at our own network. Returns the parsed URL and the addresses
// that were checked.
//
// DNS can change after an endpoint is saved, so webhookSender checks again on
// every send and connects to exactly these addresses.
//
// ALLOW_INSECURE_ENDPOINTS=true turns the checks off for local development.
const resolveEndpointUrl = async (input) => {
  let url;
  try {
    url = new URL(input);
  } catch {
    throw invalid("url must be a valid URL");
  }

  const allowInsecure = process.env.ALLOW_INSECURE_ENDPOINTS === "true";
  if (url.protocol !== "https:" && !(allowInsecure && url.protocol === "http:")) {
    throw invalid("url must start with https://");
  }
  if (url.username || url.password) throw invalid("url must not contain a username or password");
  url.hash = "";
  if (url.href.length > MAX_LENGTH) throw invalid(`url must be at most ${MAX_LENGTH} characters`);
  if (allowInsecure) return { url, addresses: null };

  // URL has already normalized forms like 0x7f.1 or 2130706433 to 127.0.0.1.
  const hostname = url.hostname.replace(/^\[|\]$/g, "");
  let addresses;
  if (net.isIP(hostname)) {
    addresses = [{ address: hostname, family: net.isIP(hostname) }];
  } else {
    try {
      addresses = await lookupAll(hostname);
    } catch {
      throw invalid("url host could not be found", "HOST_NOT_FOUND");
    }
  }

  if (addresses.length === 0 || !addresses.every((entry) => isPublicAddress(entry.address))) {
    throw invalid("url must point to a public internet address");
  }
  return { url, addresses };
};

// For saving an endpoint: returns the normalized URL.
const assertSafeEndpointUrl = async (input) => (await resolveEndpointUrl(input)).url.href;

module.exports = { resolveEndpointUrl, assertSafeEndpointUrl, isPublicAddress };
