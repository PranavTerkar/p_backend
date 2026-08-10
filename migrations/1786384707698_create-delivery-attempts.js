/**
 * @type {import('node-pg-migrate').ColumnDefinitions | undefined}
 */
export const shorthands = undefined;

/**
 * @param pgm {import('node-pg-migrate').MigrationBuilder}
 * @param run {() => void | undefined}
 * @returns {Promise<void> | void}
 */
export const up = (pgm) => {
  pgm.createTable("delivery_attempts", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    delivery_id: {
      type: "uuid",
      notNull: true,
      references: "deliveries",
      onDelete: "CASCADE",
    },
    attempt_number: { type: "integer", notNull: true },
    status: { type: "varchar(20)", notNull: true },
    http_status: { type: "integer" },
    started_at: { type: "timestamptz", notNull: true },
    completed_at: { type: "timestamptz" },
    duration_ms: { type: "integer" },
    // Headers/timing only, not full bodies — see docs/database.md for why
    // raw request/response payload retention is deferred.
    request_metadata: { type: "jsonb" },
    response_metadata: { type: "jsonb" },
    error: { type: "text" },
  });

  pgm.addConstraint("delivery_attempts", "delivery_attempts_delivery_attempt_unique", {
    unique: ["delivery_id", "attempt_number"],
  });
};

/**
 * @param pgm {import('node-pg-migrate').MigrationBuilder}
 * @param run {() => void | undefined}
 * @returns {Promise<void> | void}
 */
export const down = (pgm) => {
  pgm.dropTable("delivery_attempts");
};
