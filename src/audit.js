import 'dotenv/config';
import { readFile } from 'node:fs/promises';
import pg from 'pg';

const { Pool } = pg;

if (!process.env.DATABASE_URL) {
  throw new Error('DATABASE_URL must point to a restored staging copy.');
}

const auditSql = await readFile(new URL('../database/pre-migration-audit.sql', import.meta.url), 'utf8');
const auditWithoutComments = auditSql.replace(/^\s*--.*$/gm, '').trimStart();
if (!/^BEGIN TRANSACTION READ ONLY;/i.test(auditWithoutComments) || !/ROLLBACK;\s*$/i.test(auditWithoutComments)) {
  throw new Error('Refusing to run: audit SQL must begin READ ONLY and end with ROLLBACK.');
}
if (/^\s*(INSERT|UPDATE|DELETE|ALTER|CREATE|DROP|TRUNCATE|GRANT|REVOKE)\b/im.test(auditSql)) {
  throw new Error('Refusing to run: audit SQL contains a data/schema mutation statement.');
}

const pool = new Pool({
  connectionString: process.env.DATABASE_URL,
  ssl: process.env.DATABASE_URL.includes('localhost')
    ? false
    : { rejectUnauthorized: false }
});
const client = await pool.connect();
try {
  const results = await client.query(auditSql);
  const resultSets = Array.isArray(results) ? results : [results];
  let index = 0;
  for (const result of resultSets) {
    if (result?.command !== 'SELECT') continue;
    index += 1;
    process.stdout.write('\nAUDIT RESULT ' + index + ' (' + result.rowCount + ' rows)\n');
    if (result.rows?.length) process.stdout.write(JSON.stringify(result.rows, null, 2) + '\n');
    else process.stdout.write('No rows returned.\n');
  }
  process.stdout.write('\nRead-only database audit completed. Review all rows before migration.\n');
} catch (error) {
  try { await client.query('ROLLBACK'); } catch {}
  throw error;
} finally {
  client.release();
  await pool.end();
}
