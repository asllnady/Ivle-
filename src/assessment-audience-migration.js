import { readFile } from 'node:fs/promises';

export const assessmentAudienceMigrationName = '2026-12-assessment-audience-snapshot';

const requiredColumns = [
  ['assessments', 'id'],
  ['assessments', 'school_id'],
  ['assessments', 'academic_year'],
  ['assessments', 'grade'],
  ['assessments', 'grade_level_id'],
  ['assessments', 'section'],
  ['assessments', 'status'],
  ['assessments', 'created_at'],
  ['enrollments', 'school_id'],
  ['enrollments', 'student_id'],
  ['enrollments', 'academic_year'],
  ['enrollments', 'grade'],
  ['enrollments', 'grade_level_id'],
  ['enrollments', 'section'],
  ['enrollments', 'stage_name'],
  ['enrollments', 'status'],
  ['users', 'id'],
  ['users', 'school_id'],
  ['users', 'role'],
  ['assessment_results', 'assessment_id'],
  ['assessment_results', 'school_id'],
  ['assessment_results', 'academic_year'],
  ['assessment_results', 'student_id'],
  ['assessment_attempts', 'assessment_id'],
  ['assessment_attempts', 'school_id'],
  ['assessment_attempts', 'academic_year'],
  ['assessment_attempts', 'student_id']
];

async function assertPrerequisites(client) {
  const migrationTable = await client.query(
    "SELECT to_regclass('public.app_migrations') IS NOT NULL AS exists"
  );
  if (!migrationTable.rows[0]?.exists) {
    throw new Error('Assessment audience migration requires public.app_migrations; run the established base schema migration first.');
  }

  const tableNames = requiredColumns.map(([table]) => table);
  const columnNames = requiredColumns.map(([, column]) => column);
  const missing = await client.query(
    `SELECT required.table_name, required.column_name
       FROM unnest($1::text[], $2::text[]) AS required(table_name, column_name)
       LEFT JOIN information_schema.columns actual
         ON actual.table_schema='public'
        AND actual.table_name=required.table_name
        AND actual.column_name=required.column_name
      WHERE actual.column_name IS NULL
      ORDER BY required.table_name, required.column_name`,
    [tableNames, columnNames]
  );
  if (missing.rowCount) {
    const details = missing.rows.map(row => row.table_name + '.' + row.column_name).join(', ');
    throw new Error('Assessment audience migration prerequisites are missing: ' + details + '. No schema changes were applied.');
  }

  const compositeKey = await client.query(
    `SELECT EXISTS (
       SELECT 1 FROM pg_constraint
        WHERE conrelid='public.assessments'::regclass
          AND contype='u'
          AND pg_get_constraintdef(oid)='UNIQUE (id, school_id, academic_year)'
     ) AS exists`
  );
  if (!compositeKey.rows[0]?.exists) {
    throw new Error('Assessment audience migration requires UNIQUE (id, school_id, academic_year) on assessments. No schema changes were applied.');
  }
}

export async function applyAssessmentAudienceMigration(client) {
  await client.query('BEGIN');
  try {
    await client.query(
      "SELECT pg_advisory_xact_lock(hashtext('2026-12-assessment-audience-snapshot'))"
    );

    const migrationTable = await client.query(
      "SELECT to_regclass('public.app_migrations') IS NOT NULL AS exists"
    );
    if (!migrationTable.rows[0]?.exists) {
      throw new Error('Assessment audience migration requires public.app_migrations; run the established base schema migration first.');
    }

    const applied = await client.query(
      'SELECT 1 FROM app_migrations WHERE name=$1',
      [assessmentAudienceMigrationName]
    );
    if (applied.rowCount) {
      await client.query('COMMIT');
      return false;
    }

    await assertPrerequisites(client);
    const sql = await readFile(
      new URL('../migrations/2026-12-assessment-audience.sql', import.meta.url),
      'utf8'
    );
    await client.query(sql);
    await client.query('COMMIT');
    return true;
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  }
}
