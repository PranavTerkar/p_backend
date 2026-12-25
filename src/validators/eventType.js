const { z } = require("zod");

// Shared by events and endpoint subscriptions, so an endpoint can never
// subscribe to a type that no event could have.
module.exports = z
  .string()
  .min(1)
  .max(255)
  .regex(/^[a-z0-9]+(\.[a-z0-9]+)*$/, "type must be lowercase dot-separated segments, e.g. payment.completed");
