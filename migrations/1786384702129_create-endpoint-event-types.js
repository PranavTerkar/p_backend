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
  pgm.createTable("endpoint_event_types", {
    id: { type: "uuid", primaryKey: true, default: pgm.func("gen_random_uuid()") },
    endpoint_id: {
      type: "uuid",
      notNull: true,
      references: "endpoints",
      onDelete: "CASCADE",
    },
    event_type: { type: "varchar(255)", notNull: true },
  });

  pgm.addConstraint("endpoint_event_types", "endpoint_event_types_unique", {
    unique: ["endpoint_id", "event_type"],
  });
};

/**
 * @param pgm {import('node-pg-migrate').MigrationBuilder}
 * @param run {() => void | undefined}
 * @returns {Promise<void> | void}
 */
export const down = (pgm) => {
  pgm.dropTable("endpoint_event_types");
};
