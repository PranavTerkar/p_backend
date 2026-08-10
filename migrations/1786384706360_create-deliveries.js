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
  pgm.createTable("deliveries", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    event_id: {
      type: "uuid",
      notNull: true,
      references: "events",
      onDelete: "CASCADE",
    },
    endpoint_id: {
      type: "uuid",
      notNull: true,
      references: "endpoints",
      onDelete: "CASCADE",
    },
    status: { type: "varchar(20)", notNull: true, default: "PENDING" },
    attempt_count: { type: "integer", notNull: true, default: 0 },
    next_attempt_at: { type: "timestamptz" },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    updated_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    completed_at: { type: "timestamptz" },
  });

  pgm.addConstraint("deliveries", "deliveries_status_check", {
    check:
      "status in ('PENDING', 'QUEUED', 'PROCESSING', 'SUCCESS', 'FAILED', 'RETRYING', 'DLQ', 'CANCELLED')",
  });

  pgm.createIndex("deliveries", "event_id");
  pgm.createIndex("deliveries", ["endpoint_id", "status"]);
  // Backs the retry scheduler's due-work scan (docs/database.md).
  pgm.createIndex("deliveries", ["status", "next_attempt_at"]);
};

/**
 * @param pgm {import('node-pg-migrate').MigrationBuilder}
 * @param run {() => void | undefined}
 * @returns {Promise<void> | void}
 */
export const down = (pgm) => {
  pgm.dropTable("deliveries");
};
