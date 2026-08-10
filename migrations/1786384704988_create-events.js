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
  pgm.createTable("events", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    organization_id: {
      type: "uuid",
      notNull: true,
      references: "organizations",
      onDelete: "CASCADE",
    },
    type: { type: "varchar(255)", notNull: true },
    payload: { type: "jsonb", notNull: true },
    source: { type: "varchar(255)" },
    metadata: { type: "jsonb" },
    idempotency_key: { type: "varchar(255)" },
    // Events are immutable after creation (see docs/event-lifecycle.md) — no updated_at by design.
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
  });

  // Idempotency scope is tenant + key (docs/database.md). The partial index
  // lets idempotency_key be null for events created without one.
  pgm.createIndex("events", ["organization_id", "idempotency_key"], {
    unique: true,
    where: "idempotency_key is not null",
    name: "events_org_idempotency_key_unique",
  });

  pgm.createIndex("events", ["organization_id", "created_at"]);
};

/**
 * @param pgm {import('node-pg-migrate').MigrationBuilder}
 * @param run {() => void | undefined}
 * @returns {Promise<void> | void}
 */
export const down = (pgm) => {
  pgm.dropTable("events");
};
