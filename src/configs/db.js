const { Pool } = require("pg");
require("dotenv").config();

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
});

// Raised when Postgres drops an idle connection, for example during a restart.
// Without a listener Node would exit. The pool opens a new one when needed.
pool.on("error", (err) => {
  console.error("Lost an idle database connection:", err.message);
});

const connectDB = async () => {
  try {
    const client = await pool.connect();
    console.log(`PostgreSQL Connected: ${client.host || "local"}/${client.database}`);
    client.release();
  } catch (error) {
    console.error("Database connection failed");
    console.error(error.message);
    process.exit(1);
  }
};

module.exports = connectDB;
module.exports.pool = pool;
