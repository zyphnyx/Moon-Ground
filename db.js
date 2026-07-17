const { Pool } = require('pg');

const connectionString = process.env.DATABASE_URL?.trim();
const useSsl = process.env.DATABASE_SSL === 'true';

if (!connectionString) {
  const requiredVariables = ['DB_HOST', 'DB_NAME', 'DB_USER', 'DB_PASSWORD'];
  const missingVariables = requiredVariables.filter(
    (variable) => !process.env[variable],
  );

  if (missingVariables.length > 0) {
    throw new Error(
      `Missing database configuration: ${missingVariables.join(', ')}`,
    );
  }
}

const pool = new Pool({
  ...(connectionString
    ? { connectionString }
    : {
        host: process.env.DB_HOST,
        port: Number(process.env.DB_PORT || 5432),
        database: process.env.DB_NAME,
        user: process.env.DB_USER,
        password: process.env.DB_PASSWORD,
      }),
  ssl: useSsl ? { rejectUnauthorized: false } : false,
});

module.exports = pool;
