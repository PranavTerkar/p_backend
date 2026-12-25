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
  pgm.addColumn("deliveries", {
    is_replay: { type: "boolean", notNull: true, default: false },
  });

  // Kafka can hand us the same event twice. This makes the second fan-out a
  // no-op, while replays may still create further deliveries.
  pgm.createIndex("deliveries", ["event_id", "endpoint_id"], {
    name: "deliveries_event_endpoint_original_unique",
    unique: true,
    where: "NOT is_replay",
  });

  // The worker's "what is due" query. Finished deliveries stay out of it, so it
  // remains small however much history builds up.
  pgm.createIndex("deliveries", "next_attempt_at", {
    name: "deliveries_due_index",
    where: "status IN ('PENDING', 'RETRYING', 'PROCESSING')",
  });
};

/**
 * @param pgm {import('node-pg-migrate').MigrationBuilder}
 * @param run {() => void | undefined}
 * @returns {Promise<void> | void}
 */
export const down = (pgm) => {
  pgm.dropIndex("deliveries", "next_attempt_at", { name: "deliveries_due_index" });
  pgm.dropIndex("deliveries", ["event_id", "endpoint_id"], { name: "deliveries_event_endpoint_original_unique" });
  pgm.dropColumn("deliveries", "is_replay");
};
