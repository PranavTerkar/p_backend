const { z } = require("zod");

const eventSchema = z.object({
  type: z
    .string()
    .min(1)
    .max(255)
    .regex(/^[a-z0-9]+(\.[a-z0-9]+)*$/, "type must be lowercase dot-separated segments, e.g. payment.completed"),
  payload: z.record(z.string(), z.any()),
  source: z.string().max(255).optional(),
  metadata: z.record(z.string(), z.any()).optional(),
});

const IDEMPOTENCY_KEY_PATTERN = /^[A-Za-z0-9._-]{1,255}$/;

module.exports = async (req, res, next) => {
  const result = eventSchema.safeParse(req.body);
  if (!result.success) {
    return res.status(400).json({
      message: "Invalid event payload",
      errors: result.error.issues.map((i) => ({ path: i.path.join("."), message: i.message })),
    });
  }

  const idempotencyKey = req.header("Idempotency-Key");
  if (idempotencyKey !== undefined && !IDEMPOTENCY_KEY_PATTERN.test(idempotencyKey)) {
    return res.status(400).json({ message: "Invalid Idempotency-Key header" });
  }

  req.body = result.data;
  req.idempotencyKey = idempotencyKey || null;
  next();
};
