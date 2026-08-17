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
  // Tracks the gap between "durably persisted" and "actually in the Kafka
  // pipeline". A row with published_at IS NULL survived a Postgres commit
  // but failed to publish (e.g. broker unavailable) — it is not lost, and
  // an idempotent retry (or, from Sprint 3 on, a sweeper) can find it and
  // (re)publish it without creating a duplicate event.
  pgm.addColumn("events", {
    published_at: { type: "timestamptz" },
  });

  pgm.createIndex("events", "published_at", {
    where: "published_at is null",
    name: "events_unpublished_index",
  });
};

/**
 * @param pgm {import('node-pg-migrate').MigrationBuilder}
 * @param run {() => void | undefined}
 * @returns {Promise<void> | void}
 */
export const down = (pgm) => {
  pgm.dropColumn("events", "published_at");
};
