import 'dotenv/config';
import pg from 'pg';
import { schema } from './schema.js';

const { Pool } = pg;

if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL is required to run database migrations.');
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL.includes('localhost')
    ? false
    : { rejectUnauthorized: false }
});

const client = await pool.connect();
try {
  await client.query('BEGIN');
  await client.query(schema);
  await client.query('COMMIT');
  process.stdout.write('Database schema migration completed successfully.\\n');
} catch (error) {
  await client.query('ROLLBACK');
  process.stderr.write('Database schema migration failed; transaction rolled back.\\n');
  throw error;
} finally {
  client.release();
  await pool.end();
}
