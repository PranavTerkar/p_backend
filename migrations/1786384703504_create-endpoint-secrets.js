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
  pgm.createTable("endpoint_secrets", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    endpoint_id: {
      type: "uuid",
      notNull: true,
      references: "endpoints",
      onDelete: "CASCADE",
    },
    // Encrypted at rest, not hashed: signing needs the raw secret back
    // (see docs/database.md), unlike api_keys/passwords which only verify.
    encrypted_secret: { type: "text", notNull: true },
    version: { type: "integer", notNull: true },
    created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    revoked_at: { type: "timestamptz" },
  });

  pgm.addConstraint("endpoint_secrets", "endpoint_secrets_endpoint_version_unique", {
    unique: ["endpoint_id", "version"],
  });
};

/**
 * @param pgm {import('node-pg-migrate').MigrationBuilder}
 * @param run {() => void | undefined}
 * @returns {Promise<void> | void}
 */
export const down = (pgm) => {
  pgm.dropTable("endpoint_secrets");
};
