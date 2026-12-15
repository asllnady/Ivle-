import 'dotenv/config';
import pg from 'pg';
import { applyAssessmentAudienceMigration } from './assessment-audience-migration.js';

const { Pool } = pg;
if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL is required to run the assessment audience migration.');
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL.includes('localhost')
    ? false
    : { rejectUnauthorized: true }
});

const client = await pool.connect();
try {
  const applied = await applyAssessmentAudienceMigration(client);
  process.stdout.write(
    applied
      ? 'Assessment audience migration completed successfully.\n'
      : 'Assessment audience migration already applied; no changes were made.\n'
  );
} catch (error) {
  process.stderr.write('Assessment audience migration failed; transaction rolled back.\n');
  throw error;
} finally {
  client.release();
  await pool.end();
}
