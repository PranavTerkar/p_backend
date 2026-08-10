/**
 * @type {import('node-pg-migrate').ColumnDefinitions | undefined}
 */
export const shorthands = undefined;

/**
 * @param pgm {import('node-pg-migrate').MigrationBuilder}
 * @returns {Promise<void> | void}
 */
export const up = (pgm) => {
  // `users` predates the migration system (created ad-hoc in configs/db.js).
  // `ifNotExists` makes this a no-op there, while remaining the source of
  // truth for fresh databases.
  pgm.createTable(
    "users",
    {
      id: "id",
      name: { type: "varchar(255)", notNull: true },
      email: { type: "varchar(255)", notNull: true, unique: true },
      password: { type: "varchar(255)", notNull: true },
      created_at: { type: "timestamptz", notNull: true, default: pgm.func("now()") },
    },
    { ifNotExists: true }
  );
};

/**
 * @param pgm {import('node-pg-migrate').MigrationBuilder}
 * @returns {Promise<void> | void}
 */
export const down = (pgm) => {
  pgm.dropTable("users");
};
