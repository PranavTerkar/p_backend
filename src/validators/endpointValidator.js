const { z } = require("zod");
const eventType = require("./eventType");

const fields = {
  name: z.string().trim().min(1).max(255),
  url: z.string().min(1).max(2048),
  eventTypes: z
    .array(eventType)
    .min(1, "Choose at least one event type")
    .max(100)
    .transform((types) => [...new Set(types)].sort()),
};

const createSchema = z.object({ organizationId: z.uuid(), ...fields });

const updateSchema = z
  .object({ ...fields, status: z.enum(["ACTIVE", "DISABLED"]) })
  .partial()
  .refine((body) => Object.keys(body).length > 0, "Nothing to update");

const validate = (schema) => (req, res, next) => {
  const result = schema.safeParse(req.body);
  if (!result.success) {
    const issues = result.error.issues.map((i) => ({ path: i.path.join("."), message: i.message }));
    const [first] = issues;
    // The event type messages already read well alone; "eventTypes.0:" would only confuse.
    const standsAlone = first.path === "" || first.path.startsWith("eventTypes");
    return res.status(400).json({
      message: standsAlone ? first.message : `${first.path}: ${first.message}`,
      errors: issues,
    });
  }
  req.body = result.data;
  next();
};

module.exports = { validateCreate: validate(createSchema), validateUpdate: validate(updateSchema) };
