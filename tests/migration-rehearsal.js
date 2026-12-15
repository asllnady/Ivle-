import pg from 'pg';
import { readFile } from 'node:fs/promises';
import { schema } from '../src/schema.js';
import { applyAssessmentAudienceMigration } from '../src/assessment-audience-migration.js';

const { Pool } = pg;
const pool = new Pool({ connectionString: process.env.DATABASE_URL });
const legacyPath = process.env.LEGACY_SCHEMA_FILE;
if (!legacyPath) throw new Error('LEGACY_SCHEMA_FILE is required');
const source = await readFile(legacyPath, 'utf8');
const legacy = source.match(/export const schema\s*=\s*`([\s\S]*?)`;/)?.[1];
if (!legacy) throw new Error('Cannot read legacy schema export');
const audit = await readFile(new URL('../database/pre-migration-audit.sql', import.meta.url), 'utf8');
const client = await pool.connect();
const id = {
 school:'10000000-0000-4000-8000-000000000001',
 teacher:'20000000-0000-4000-8000-000000000001',
 student:'20000000-0000-4000-8000-000000000002',
 formerResultStudent:'20000000-0000-4000-8000-000000000003',
 formerAttemptStudent:'20000000-0000-4000-8000-000000000004',
 assessment:'80000000-0000-4000-8000-000000000001',
 publishAssessment:'80000000-0000-4000-8000-000000000002',
 lateStudent:'20000000-0000-4000-8000-000000000005',
 formerAttempt:'90000000-0000-4000-8000-000000000001',
 book:'30000000-0000-4000-8000-000000000001',
 unit:'40000000-0000-4000-8000-000000000001',
 assignment:'50000000-0000-4000-8000-000000000001',
 mapping:'60000000-0000-4000-8000-000000000001',
 session:'70000000-0000-4000-8000-000000000001'
};
try {
 await client.query(legacy);
 await client.query("INSERT INTO schools(id,name) VALUES($1,'CI rehearsal')",[id.school]);
 await client.query(`INSERT INTO users(id,school_id,full_name,login_id,password_hash,role) VALUES
 ($1,$5,'Teacher','ci-teacher','test-hash','teacher'),
 ($2,$5,'Student','ci-student','test-hash','student'),
 ($3,$5,'Former result student','ci-former-result','test-hash','student'),
 ($4,$5,'Former attempt student','ci-former-attempt','test-hash','student')`,[id.teacher,id.student,id.formerResultStudent,id.formerAttemptStudent,id.school]);
 await client.query(`INSERT INTO enrollments(school_id,student_id,grade,section,academic_year,status)
 VALUES($1,$2,'Grade 1','A','2026-2027','active')`,[id.school,id.student]);
 await client.query(`INSERT INTO books(id,school_id,title,subject,grade,created_by)
 VALUES($1,$2,'Legacy book','English','Grade 1',$3)`,[id.book,id.school,id.teacher]);
 await client.query(`INSERT INTO teacher_book_assignments(school_id,teacher_id,book_id,grade)
 VALUES($1,$2,$3,'Grade 1')`,[id.school,id.teacher,id.book]);
 await client.query(`INSERT INTO units(id,book_id,unit_number,title) VALUES($1,$2,1,'Unit 1')`,[id.unit,id.book]);
 await client.query(`INSERT INTO lessons_chunks(book_id,unit_id,lesson_title,page_number,content)
 VALUES($1,$2,'Lesson 1',1,'Keep this legacy content')`,[id.book,id.unit]);
 await client.query(`INSERT INTO teacher_assignments(id,school_id,teacher_id,subject)
 VALUES($1,$2,$3,'English')`,[id.assignment,id.school,id.teacher]);
 await client.query(`INSERT INTO teacher_assignment_grades(id,assignment_id,grade,section,book_id)
 VALUES($1,$2,'Grade 1','A',$3)`,[id.mapping,id.assignment,id.book]);
 await client.query(`INSERT INTO teacher_lesson_sessions(id,school_id,teacher_id,assignment_id,grade,section,book_id,unit_id,lesson_title)
 VALUES($1,$2,$3,$4,'Grade 1','A',$5,$6,'Lesson 1')`,[id.session,id.school,id.teacher,id.assignment,id.book,id.unit]);

 // Rehearse the standalone audience migration against the current main-branch
 // schema, before the PR's full schema migration adds the same objects. Keep the
 // live publication trigger out of this historical-backfill fixture; it is tested below.
 await client.query('DROP TRIGGER IF EXISTS trg_snapshot_assessment_audience ON assessments');
 await client.query(`INSERT INTO assessments(
  id,school_id,academic_year,teacher_id,assignment_id,book_id,grade,section,
  assessment_type,title,status
 ) VALUES($1,$2,'2026-2027',$3,$4,$5,'Grade 1','A','monthly','Audience migration rehearsal','published')`,
 [id.assessment,id.school,id.teacher,id.assignment,id.book]);
 await client.query(`INSERT INTO assessment_attempts(
  id,assessment_id,school_id,academic_year,student_id,attempt_number,status,submitted_at
 ) VALUES($1,$2,$3,'2026-2027',$4,1,'submitted',now())`,
 [id.formerAttempt,id.assessment,id.school,id.formerAttemptStudent]);
 await client.query(`INSERT INTO assessment_results(
  assessment_id,school_id,academic_year,student_id,result_source,score,max_score,recorded_by
 ) VALUES($1,$2,'2026-2027',$3,'paper',8,10,$4)`,
 [id.assessment,id.school,id.formerResultStudent,id.teacher]);
 const attemptCountBeforeAudienceMigration = (await client.query(
  'SELECT count(*)::int AS count FROM assessment_attempts WHERE assessment_id=$1',[id.assessment]
 )).rows[0].count;
 const resultCountBeforeAudienceMigration = (await client.query(
  'SELECT count(*)::int AS count FROM assessment_results WHERE assessment_id=$1',[id.assessment]
 )).rows[0].count;
 const appliedAudienceMigration = await applyAssessmentAudienceMigration(client);
 if (!appliedAudienceMigration) throw new Error('Standalone assessment audience migration unexpectedly reported as already applied.');
 const audienceRows = await client.query(
  'SELECT student_id,grade_snapshot,section_snapshot,enrollment_status_snapshot FROM assessment_audience WHERE assessment_id=$1 ORDER BY student_id',
  [id.assessment]
 );
 if (audienceRows.rowCount !== 2) throw new Error('Audience migration did not limit historical backfill to students with recorded results or attempts: '+JSON.stringify(audienceRows.rows));
 const formerResultAudience = audienceRows.rows.find(row => row.student_id===id.formerResultStudent);
 const formerAttemptAudience = audienceRows.rows.find(row => row.student_id===id.formerAttemptStudent);
 if (audienceRows.rows.some(row => row.student_id===id.student))
  throw new Error('Audience migration incorrectly added a student based only on current enrollment.');
 if (!formerResultAudience || formerResultAudience.enrollment_status_snapshot!=='completed')
  throw new Error('Audience migration did not preserve a former student represented by a result.');
 if (!formerAttemptAudience || formerAttemptAudience.enrollment_status_snapshot!=='completed')
  throw new Error('Audience migration did not preserve a former student represented by an attempt.');
 await client.query(
  "UPDATE enrollments SET grade='Changed Grade',stage_name='Changed Stage' WHERE school_id=$1 AND student_id=$2 AND academic_year='2026-2027'",
  [id.school,id.student]
 );
 const frozenAfterEnrollmentChange = await client.query(
  'SELECT count(*)::int AS count FROM assessment_audience WHERE assessment_id=$1 AND student_id=$2',
  [id.assessment,id.student]
 );
 if (frozenAfterEnrollmentChange.rows[0]?.count!==0)
  throw new Error('A student with no historical result or attempt was added to the legacy audience.');
 await client.query(
  "UPDATE enrollments SET grade='Grade 1',stage_name=NULL WHERE school_id=$1 AND student_id=$2 AND academic_year='2026-2027'",
  [id.school,id.student]
 );
 const repeatedAudienceMigration = await applyAssessmentAudienceMigration(client);
 if (repeatedAudienceMigration) throw new Error('Standalone audience migration did not honor its app_migrations marker.');
 const audienceCountAfterRepeat = (await client.query(
  'SELECT count(*)::int AS count FROM assessment_audience WHERE assessment_id=$1',[id.assessment]
 )).rows[0].count;
 const attemptCountAfterAudienceMigration = (await client.query(
  'SELECT count(*)::int AS count FROM assessment_attempts WHERE assessment_id=$1',[id.assessment]
 )).rows[0].count;
 const resultCountAfterAudienceMigration = (await client.query(
  'SELECT count(*)::int AS count FROM assessment_results WHERE assessment_id=$1',[id.assessment]
 )).rows[0].count;
 if (audienceCountAfterRepeat!==2 || attemptCountAfterAudienceMigration!==attemptCountBeforeAudienceMigration || resultCountAfterAudienceMigration!==resultCountBeforeAudienceMigration)
  throw new Error('Repeated audience migration changed audience, attempt or result counts.');

 // Verify the live trigger path separately from migration backfill: a draft has
 // no audience, first publication snapshots the exact matching current roster,
 // and later enrollments cannot join the already-locked audience.
 await client.query(`INSERT INTO users(id,school_id,full_name,login_id,password_hash,role)
  VALUES($1,$2,'Late enrollee','ci-late-student','test-hash','student')`,[id.lateStudent,id.school]);
 await client.query(`INSERT INTO assessments(
  id,school_id,academic_year,teacher_id,assignment_id,book_id,grade,section,
  assessment_type,title,status
 ) VALUES($1,$2,'2026-2027',$3,$4,$5,'Grade 1','A','monthly','First publication trigger rehearsal','draft')`,
 [id.publishAssessment,id.school,id.teacher,id.assignment,id.book]);
 const draftAudience = await client.query(
  'SELECT count(*)::int AS count FROM assessment_audience WHERE assessment_id=$1',[id.publishAssessment]
 );
 const draftLock = await client.query(
  'SELECT audience_locked_at FROM assessments WHERE id=$1',[id.publishAssessment]
 );
 if (draftAudience.rows[0]?.count!==0 || draftLock.rows[0]?.audience_locked_at!==null)
  throw new Error('A draft assessment unexpectedly locked or populated its audience.');
 await client.query("UPDATE assessments SET status='published' WHERE id=$1",[id.publishAssessment]);
 const firstPublishedAudience = await client.query(
  'SELECT student_id,grade_snapshot,section_snapshot,enrollment_status_snapshot FROM assessment_audience WHERE assessment_id=$1',
  [id.publishAssessment]
 );
 const publishedLock = await client.query(
  'SELECT audience_locked_at FROM assessments WHERE id=$1',[id.publishAssessment]
 );
 if (firstPublishedAudience.rowCount!==1 || firstPublishedAudience.rows[0]?.student_id!==id.student ||
     firstPublishedAudience.rows[0]?.grade_snapshot!=='Grade 1' || firstPublishedAudience.rows[0]?.section_snapshot!=='A' ||
     firstPublishedAudience.rows[0]?.enrollment_status_snapshot!=='active' || !publishedLock.rows[0]?.audience_locked_at)
  throw new Error('First publication did not snapshot the exact matching roster and lock timestamp: '+JSON.stringify({audience:firstPublishedAudience.rows,lockedAt:publishedLock.rows[0]?.audience_locked_at}));
 await client.query(`INSERT INTO enrollments(school_id,student_id,grade,section,academic_year,status)
  VALUES($1,$2,'Grade 1','A','2026-2027','active')`,[id.school,id.lateStudent]);
 await client.query("UPDATE assessments SET title='Published title edit' WHERE id=$1",[id.publishAssessment]);
 const audienceAfterLateEnrollment = await client.query(
  'SELECT student_id FROM assessment_audience WHERE assessment_id=$1 ORDER BY student_id',[id.publishAssessment]
 );
 if (audienceAfterLateEnrollment.rowCount!==1 || audienceAfterLateEnrollment.rows[0]?.student_id!==id.student)
  throw new Error('A student enrolled after first publication was incorrectly added to the locked audience.');
 const audited=await client.query(audit);
 const sets=Array.isArray(audited)?audited.filter(x=>x.command==='SELECT'):[audited];
 if (sets.slice(1).some(x=>x.rowCount>0)) throw new Error('Seeded legacy data has pre-migration audit findings: '+JSON.stringify(sets.slice(1).map(x=>x.rows)));
 await client.query('BEGIN');
 await client.query(schema);
 await client.query('COMMIT');
 const audienceAfterFullSchema = await client.query(
  'SELECT student_id FROM assessment_audience WHERE assessment_id=$1 ORDER BY student_id',[id.assessment]
 );
 if (audienceAfterFullSchema.rowCount!==2 ||
     audienceAfterFullSchema.rows.some(row=>row.student_id===id.student) ||
     !audienceAfterFullSchema.rows.some(row=>row.student_id===id.formerResultStudent) ||
     !audienceAfterFullSchema.rows.some(row=>row.student_id===id.formerAttemptStudent))
  throw new Error('Full schema initialization changed the historical audience by including a current-only enrollee or dropping a student with recorded history: '+JSON.stringify(audienceAfterFullSchema.rows));
 const check=await client.query(`SELECT b.school_id,
 (SELECT count(*)::int FROM units WHERE book_id=b.id) units,
 (SELECT count(*)::int FROM lessons_chunks WHERE book_id=b.id) lessons,
 (SELECT count(*)::int FROM teacher_book_assignments WHERE book_id=b.id) old_assignments,
 (SELECT count(*)::int FROM teacher_assignment_grades WHERE book_id=b.id) mappings
 FROM books b WHERE b.id=$1`,[id.book]);
 const row=check.rows[0];
 if (!row || row.school_id!==id.school || row.units!==1 || row.lessons!==1 || row.old_assignments!==1 || row.mappings!==1)
  throw new Error('Legacy data preservation/backfill check failed: '+JSON.stringify(row));
 process.stdout.write('Legacy migration rehearsal passed: audit clean; school ownership backfilled; book, unit, lesson and assignment data preserved.\n');
} catch(e) {
 try { await client.query('ROLLBACK'); } catch {}
 throw e;
} finally { client.release(); await pool.end(); }
