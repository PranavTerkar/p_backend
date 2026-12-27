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
  // The worker now looks for due deliveries endpoint by endpoint, so that a long
  // backlog at one endpoint isn't read to find another's.
  pgm.createIndex("deliveries", ["endpoint_id", "next_attempt_at"], {
    name: "deliveries_endpoint_due_index",
    where: "status IN ('PENDING', 'RETRYING', 'PROCESSING')",
  });
  // Counts what is being sent to an endpoint right now.
  pgm.createIndex("deliveries", "endpoint_id", {
    name: "deliveries_endpoint_processing_index",
    where: "status = 'PROCESSING'",
  });
  pgm.dropIndex("deliveries", "next_attempt_at", { name: "deliveries_due_index" });
};

/**
 * @param pgm {import('node-pg-migrate').MigrationBuilder}
 * @param run {() => void | undefined}
 * @returns {Promise<void> | void}
 */
export const down = (pgm) => {
  pgm.createIndex("deliveries", "next_attempt_at", {
    name: "deliveries_due_index",
    where: "status IN ('PENDING', 'RETRYING', 'PROCESSING')",
  });
  pgm.dropIndex("deliveries", "endpoint_id", { name: "deliveries_endpoint_processing_index" });
  pgm.dropIndex("deliveries", ["endpoint_id", "next_attempt_at"], { name: "deliveries_endpoint_due_index" });
};
