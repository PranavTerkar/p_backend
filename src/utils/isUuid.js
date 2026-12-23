const UUID_PATTERN = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

// Postgres raises an error when a malformed id reaches a uuid column, so ids
// from the outside are checked first and answered with a 400 instead of a 500.
module.exports = (value) => typeof value === "string" && UUID_PATTERN.test(value);
