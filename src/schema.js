export const schema = `
CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE TABLE IF NOT EXISTS schools (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), name text NOT NULL, school_type text NOT NULL DEFAULT 'annex' CHECK(school_type IN ('annex','kindergarten','custom')), status text NOT NULL DEFAULT 'active' CHECK(status IN ('active','suspended')), created_at timestamptz NOT NULL DEFAULT now());
ALTER TABLE schools ADD COLUMN IF NOT EXISTS school_type text NOT NULL DEFAULT 'annex';
ALTER TABLE schools DROP CONSTRAINT IF EXISTS schools_school_type_check;
ALTER TABLE schools ADD CONSTRAINT schools_school_type_check CHECK(school_type IN ('annex','kindergarten','custom'));

-- Schools are suspended rather than hard-deleted so all tenant records remain auditable.
CREATE OR REPLACE FUNCTION prevent_school_hard_delete()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 RAISE EXCEPTION 'school_hard_delete_forbidden: suspend the school instead'
  USING ERRCODE = '23514';
END;
$$;
DROP TRIGGER IF EXISTS trg_prevent_school_hard_delete ON schools;
CREATE TRIGGER trg_prevent_school_hard_delete
 BEFORE DELETE ON schools
 FOR EACH ROW EXECUTE FUNCTION prevent_school_hard_delete();

CREATE TABLE IF NOT EXISTS users (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), school_id uuid REFERENCES schools(id) ON DELETE CASCADE, full_name text NOT NULL, login_id text NOT NULL UNIQUE, password_hash text NOT NULL, role text NOT NULL CHECK(role IN ('super_admin','school_admin','teacher','student')), must_change_password boolean NOT NULL DEFAULT true, is_active boolean NOT NULL DEFAULT true, grade text, section text, created_at timestamptz NOT NULL DEFAULT now(), CHECK ((role='super_admin' AND school_id IS NULL) OR (role<>'super_admin' AND school_id IS NOT NULL)));
CREATE INDEX IF NOT EXISTS idx_users_school_role ON users(school_id, role);
-- User accounts are deactivated, never hard-deleted, to preserve enrollments and academic history.
CREATE OR REPLACE FUNCTION prevent_user_hard_delete()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 RAISE EXCEPTION 'user_hard_delete_forbidden: deactivate the account instead'
  USING ERRCODE = '23514';
END;
$$;
DROP TRIGGER IF EXISTS trg_prevent_user_hard_delete ON users;
CREATE TRIGGER trg_prevent_user_hard_delete
 BEFORE DELETE ON users
 FOR EACH ROW EXECUTE FUNCTION prevent_user_hard_delete();
CREATE TABLE IF NOT EXISTS school_academic_year_settings (school_id uuid PRIMARY KEY REFERENCES schools(id) ON DELETE CASCADE, academic_year text NOT NULL, updated_by uuid REFERENCES users(id) ON DELETE SET NULL, updated_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS enrollments (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), school_id uuid NOT NULL REFERENCES schools(id) ON DELETE CASCADE, student_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE, grade text NOT NULL, section text, academic_year text NOT NULL, status text NOT NULL DEFAULT 'active', stage_name text, UNIQUE(school_id,student_id,academic_year));
ALTER TABLE enrollments ADD COLUMN IF NOT EXISTS stage_name text;
CREATE INDEX IF NOT EXISTS idx_enrollments_school_grade ON enrollments(school_id,grade,section);
CREATE TABLE IF NOT EXISTS books (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), school_id uuid NOT NULL REFERENCES schools(id) ON DELETE CASCADE, title text NOT NULL, subject text NOT NULL, grade text NOT NULL, created_by uuid REFERENCES users(id) ON DELETE SET NULL, created_at timestamptz NOT NULL DEFAULT now());
CREATE TABLE IF NOT EXISTS units (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), book_id uuid NOT NULL REFERENCES books(id) ON DELETE CASCADE, unit_number int NOT NULL, title text NOT NULL, UNIQUE(book_id,unit_number));
CREATE TABLE IF NOT EXISTS lessons_chunks (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), book_id uuid NOT NULL REFERENCES books(id) ON DELETE CASCADE, unit_id uuid REFERENCES units(id) ON DELETE CASCADE, lesson_title text NOT NULL, page_number int NOT NULL, content text NOT NULL);
CREATE INDEX IF NOT EXISTS idx_chunks_book_unit_page ON lessons_chunks(book_id,unit_id,page_number);
CREATE INDEX IF NOT EXISTS idx_chunks_content_fts ON lessons_chunks USING GIN(to_tsvector('simple',content));
CREATE TABLE IF NOT EXISTS teacher_book_assignments (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), school_id uuid NOT NULL REFERENCES schools(id) ON DELETE CASCADE, teacher_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE, book_id uuid NOT NULL REFERENCES books(id) ON DELETE CASCADE, grade text NOT NULL, UNIQUE(school_id,teacher_id,book_id,grade));
CREATE TABLE IF NOT EXISTS school_curriculum_settings (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), school_id uuid NOT NULL REFERENCES schools(id) ON DELETE CASCADE, teacher_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE, book_id uuid NOT NULL REFERENCES books(id) ON DELETE CASCADE, active_unit_id uuid REFERENCES units(id) ON DELETE SET NULL, teacher_guidance text NOT NULL DEFAULT '', updated_at timestamptz NOT NULL DEFAULT now(), UNIQUE(school_id,teacher_id,book_id));
CREATE TABLE IF NOT EXISTS student_questions (id uuid PRIMARY KEY DEFAULT gen_random_uuid(), school_id uuid NOT NULL REFERENCES schools(id) ON DELETE CASCADE, student_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE, book_id uuid REFERENCES books(id) ON DELETE SET NULL, unit_id uuid REFERENCES units(id) ON DELETE SET NULL, page_number int, question_text text NOT NULL, ai_answer text, teacher_reply text, status text NOT NULL DEFAULT 'answered_by_ai' CHECK(status IN ('answered_by_ai','needs_teacher','reviewed_by_teacher')), created_at timestamptz NOT NULL DEFAULT now());
CREATE INDEX IF NOT EXISTS idx_questions_school_status ON student_questions(school_id,status,created_at DESC);
CREATE INDEX IF NOT EXISTS idx_questions_student ON student_questions(student_id,created_at DESC);
ALTER TABLE books ADD COLUMN IF NOT EXISTS pdf_path text;
ALTER TABLE books ADD COLUMN IF NOT EXISTS pdf_filename text;
ALTER TABLE books ADD COLUMN IF NOT EXISTS pdf_pages int NOT NULL DEFAULT 0;
ALTER TABLE books ADD COLUMN IF NOT EXISTS pdf_uploaded_at timestamptz;
ALTER TABLE lessons_chunks ADD COLUMN IF NOT EXISTS source_type text NOT NULL DEFAULT 'manual';
CREATE INDEX IF NOT EXISTS idx_chunks_source_type ON lessons_chunks(book_id,source_type);
-- Flexible teacher-to-subject assignments with one or more grade/book mappings.
CREATE TABLE IF NOT EXISTS teacher_assignments (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 school_id uuid NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
 teacher_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 subject text NOT NULL,
 status text NOT NULL DEFAULT 'active' CHECK(status IN ('active','inactive')),
 created_by uuid REFERENCES users(id) ON DELETE SET NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(school_id,teacher_id,subject)
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_teacher_assignments_id_school_teacher ON teacher_assignments(id,school_id,teacher_id);
CREATE TABLE IF NOT EXISTS teacher_assignment_grades (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 assignment_id uuid NOT NULL REFERENCES teacher_assignments(id) ON DELETE CASCADE,
 grade text NOT NULL,
 section text,
 book_id uuid NOT NULL REFERENCES books(id) ON DELETE CASCADE,
 status text NOT NULL DEFAULT 'active' CHECK(status IN ('active','inactive')),
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(assignment_id,grade,book_id)
);
CREATE INDEX IF NOT EXISTS idx_assignment_grades_book_grade ON teacher_assignment_grades(book_id,grade,status);
CREATE INDEX IF NOT EXISTS idx_assignments_school_teacher ON teacher_assignments(school_id,teacher_id,status);
CREATE TABLE IF NOT EXISTS teacher_lesson_sessions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 school_id uuid NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
 teacher_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 assignment_id uuid NOT NULL REFERENCES teacher_assignments(id) ON DELETE CASCADE,
 grade text NOT NULL,
 section text,
 book_id uuid NOT NULL REFERENCES books(id) ON DELETE CASCADE,
 unit_id uuid REFERENCES units(id) ON DELETE SET NULL,
 title text NOT NULL DEFAULT 'شرح الدرس',
 lesson_title text NOT NULL DEFAULT '',
 status text NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','published')),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_teacher_sessions_owner ON teacher_lesson_sessions(school_id,teacher_id,book_id,grade,updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_teacher_sessions_published ON teacher_lesson_sessions(school_id,book_id,grade,status);
CREATE TABLE IF NOT EXISTS whiteboard_pages (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 session_id uuid NOT NULL REFERENCES teacher_lesson_sessions(id) ON DELETE CASCADE,
 page_number integer NOT NULL,
 elements jsonb NOT NULL DEFAULT '[]'::jsonb,
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(session_id,page_number)
);
CREATE TABLE IF NOT EXISTS teacher_lesson_notes (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 session_id uuid NOT NULL REFERENCES teacher_lesson_sessions(id) ON DELETE CASCADE,
 teacher_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 visibility text NOT NULL DEFAULT 'private' CHECK(visibility IN ('private','published')),
 content text NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_lesson_notes_session_visibility ON teacher_lesson_notes(session_id,visibility);


-- School-owned curriculum: one-time reset of the former global library.
ALTER TABLE users ADD COLUMN IF NOT EXISTS section text;
ALTER TABLE books ADD COLUMN IF NOT EXISTS school_id uuid REFERENCES schools(id) ON DELETE CASCADE;
ALTER TABLE teacher_assignment_grades ADD COLUMN IF NOT EXISTS section text;
ALTER TABLE teacher_lesson_sessions ADD COLUMN IF NOT EXISTS section text;
ALTER TABLE teacher_lesson_sessions ADD COLUMN IF NOT EXISTS lesson_content text NOT NULL DEFAULT '';
ALTER TABLE teacher_lesson_sessions ADD COLUMN IF NOT EXISTS lesson_description text NOT NULL DEFAULT '';
-- Preserve legacy unit labels as descriptive lesson metadata without deleting unit records.
UPDATE teacher_lesson_sessions s
SET lesson_description=concat_ws(' — ','الوحدة ' || u.unit_number::text,u.title)
FROM units u
WHERE s.unit_id=u.id AND COALESCE(s.lesson_description,'')='';
-- Direct teacher/student lesson messaging and per-assignment lesson schedule.
CREATE TABLE IF NOT EXISTS lesson_conversations (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 school_id uuid NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
 lesson_id uuid NOT NULL REFERENCES teacher_lesson_sessions(id) ON DELETE CASCADE,
 student_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 teacher_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(lesson_id,student_id)
);
CREATE TABLE IF NOT EXISTS lesson_messages (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 conversation_id uuid NOT NULL REFERENCES lesson_conversations(id) ON DELETE CASCADE,
 sender_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 sender_role text NOT NULL CHECK(sender_role IN ('student','teacher')),
 message text NOT NULL CHECK(length(trim(message)) BETWEEN 1 AND 5000),
 created_at timestamptz NOT NULL DEFAULT now(),
 read_at timestamptz
);
CREATE INDEX IF NOT EXISTS idx_lesson_conversations_teacher ON lesson_conversations(school_id,teacher_id,updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_lesson_messages_conversation ON lesson_messages(conversation_id,created_at);
-- Keep conversation history when an account is hard-deleted: account removal
-- must be blocked while it is referenced by a conversation or message.
DO $conversation_history$
BEGIN
 IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname='lesson_conversations_student_id_fkey' AND conrelid='lesson_conversations'::regclass) THEN
   ALTER TABLE lesson_conversations DROP CONSTRAINT lesson_conversations_student_id_fkey;
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='fk_lesson_conversations_student_history' AND conrelid='lesson_conversations'::regclass) THEN
   ALTER TABLE lesson_conversations ADD CONSTRAINT fk_lesson_conversations_student_history
    FOREIGN KEY(student_id) REFERENCES users(id) ON DELETE RESTRICT;
 END IF;
 IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname='lesson_conversations_teacher_id_fkey' AND conrelid='lesson_conversations'::regclass) THEN
   ALTER TABLE lesson_conversations DROP CONSTRAINT lesson_conversations_teacher_id_fkey;
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='fk_lesson_conversations_teacher_history' AND conrelid='lesson_conversations'::regclass) THEN
   ALTER TABLE lesson_conversations ADD CONSTRAINT fk_lesson_conversations_teacher_history
    FOREIGN KEY(teacher_id) REFERENCES users(id) ON DELETE RESTRICT;
 END IF;
 IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname='lesson_messages_sender_id_fkey' AND conrelid='lesson_messages'::regclass) THEN
   ALTER TABLE lesson_messages DROP CONSTRAINT lesson_messages_sender_id_fkey;
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='fk_lesson_messages_sender_history' AND conrelid='lesson_messages'::regclass) THEN
   ALTER TABLE lesson_messages ADD CONSTRAINT fk_lesson_messages_sender_history
    FOREIGN KEY(sender_id) REFERENCES users(id) ON DELETE RESTRICT;
 END IF;
END $conversation_history$;




CREATE TABLE IF NOT EXISTS lesson_schedule (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 school_id uuid NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
 lesson_id uuid NOT NULL REFERENCES teacher_lesson_sessions(id) ON DELETE CASCADE,
 assignment_id uuid NOT NULL REFERENCES teacher_assignments(id) ON DELETE CASCADE,
 teacher_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 scheduled_at timestamptz NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(lesson_id)
);
CREATE INDEX IF NOT EXISTS idx_lesson_schedule_assignment_date ON lesson_schedule(school_id,assignment_id,scheduled_at);
CREATE TABLE IF NOT EXISTS app_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now());
DO $$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM app_migrations WHERE name='2026-12-school-owned-empty-curriculum') THEN
   -- Preserve existing school curriculum, lessons, and student questions.
   -- This migration is intentionally non-destructive.
   UPDATE users u SET section=en.section
   FROM enrollments en
   WHERE u.role='student' AND u.section IS NULL AND en.student_id=u.id AND en.school_id=u.school_id
     AND en.id=(SELECT e2.id FROM enrollments e2 WHERE e2.student_id=u.id AND e2.school_id=u.school_id ORDER BY e2.academic_year DESC LIMIT 1);
   INSERT INTO app_migrations(name) VALUES('2026-12-school-owned-empty-curriculum');
 END IF;
END $$;
-- Backfill legacy global books only when ownership is unambiguous.
UPDATE books b
SET school_id = owners.school_id
FROM (
  SELECT book_id, MIN(school_id::text)::uuid AS school_id
  FROM teacher_book_assignments
  GROUP BY book_id
  HAVING COUNT(DISTINCT school_id) = 1
) owners
WHERE b.id = owners.book_id AND b.school_id IS NULL;

-- For books without a legacy assignment, the creator's school is a safe fallback.
UPDATE books b
SET school_id = u.school_id
FROM users u
WHERE b.school_id IS NULL
  AND b.created_by = u.id
  AND u.school_id IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM teacher_book_assignments tba
    WHERE tba.book_id = b.id
    GROUP BY tba.book_id
    HAVING COUNT(DISTINCT tba.school_id) > 1
  );

DO $$
DECLARE unresolved_count integer;
BEGIN
  SELECT COUNT(*) INTO unresolved_count FROM books WHERE school_id IS NULL;
  IF unresolved_count > 0 THEN
    RAISE EXCEPTION
      'School ownership migration stopped: % legacy book(s) have no unambiguous school. Resolve shared or orphaned book ownership before retrying.',
      unresolved_count;
  END IF;
END $$;
ALTER TABLE books ALTER COLUMN school_id SET NOT NULL;
ALTER TABLE teacher_assignment_grades DROP CONSTRAINT IF EXISTS teacher_assignment_grades_assignment_id_grade_book_id_key;
CREATE UNIQUE INDEX IF NOT EXISTS uq_assignment_grade_book_section
 ON teacher_assignment_grades(assignment_id,grade,book_id,COALESCE(section,''));
CREATE INDEX IF NOT EXISTS idx_books_school_subject_grade ON books(school_id,subject,grade);
CREATE UNIQUE INDEX IF NOT EXISTS uq_books_id_school ON books(id,school_id);
-- Additive security hardening for teacher-to-class assignments.
-- Existing rows are preserved; the NOT VALID foreign key checks new writes
-- while allowing a later data audit before full validation.
CREATE INDEX IF NOT EXISTS idx_enrollments_student_scope
 ON enrollments(school_id,student_id,grade,section,status);
CREATE INDEX IF NOT EXISTS idx_assignment_grade_scope
 ON teacher_assignment_grades(assignment_id,book_id,grade,section,status);
CREATE INDEX IF NOT EXISTS idx_sessions_student_scope
 ON teacher_lesson_sessions(school_id,grade,section,status,updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_sessions_assignment_teacher
 ON teacher_lesson_sessions(assignment_id,school_id,teacher_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_teacher_assignments_scope_identity
 ON teacher_assignments(id,school_id,teacher_id);
DO $migration$
BEGIN
 IF NOT EXISTS (
   SELECT 1 FROM pg_constraint
   WHERE conname='fk_lesson_session_assignment_scope'
     AND conrelid='teacher_lesson_sessions'::regclass
 ) THEN
   ALTER TABLE teacher_lesson_sessions
    ADD CONSTRAINT fk_lesson_session_assignment_scope
    FOREIGN KEY (assignment_id,school_id,teacher_id)
    REFERENCES teacher_assignments(id,school_id,teacher_id)
    NOT VALID;
 END IF;
END $migration$;


-- Homework is scoped to the exact lesson, teacher assignment, and school.
CREATE TABLE IF NOT EXISTS lesson_homework (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 school_id uuid NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
 lesson_id uuid NOT NULL REFERENCES teacher_lesson_sessions(id) ON DELETE CASCADE,
 assignment_id uuid NOT NULL REFERENCES teacher_assignments(id) ON DELETE CASCADE,
 teacher_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 title text NOT NULL CHECK(length(trim(title)) BETWEEN 1 AND 240),
 instructions text NOT NULL DEFAULT '',
 due_at timestamptz,
 status text NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','published')),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS idx_homework_lesson_scope ON lesson_homework(school_id,lesson_id,status,due_at);
CREATE INDEX IF NOT EXISTS idx_homework_teacher_scope ON lesson_homework(school_id,teacher_id,created_at DESC);
CREATE TABLE IF NOT EXISTS homework_questions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 homework_id uuid NOT NULL REFERENCES lesson_homework(id) ON DELETE CASCADE,
 question_text text NOT NULL CHECK(length(trim(question_text)) BETWEEN 1 AND 3000),
 question_type text NOT NULL DEFAULT 'text' CHECK(question_type IN ('text','multiple_choice')),
 options jsonb NOT NULL DEFAULT '[]'::jsonb,
 position integer NOT NULL DEFAULT 1 CHECK(position > 0),
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(homework_id,position)
);
CREATE TABLE IF NOT EXISTS homework_submissions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 homework_id uuid NOT NULL REFERENCES lesson_homework(id) ON DELETE CASCADE,
 school_id uuid NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
 student_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
 status text NOT NULL DEFAULT 'submitted' CHECK(status IN ('submitted','reviewed')),
 submitted_at timestamptz NOT NULL DEFAULT now(),
 score numeric(7,2),
 feedback text NOT NULL DEFAULT '',
 graded_by uuid REFERENCES users(id) ON DELETE SET NULL,
 graded_at timestamptz,
 UNIQUE(homework_id,student_id)
);
CREATE INDEX IF NOT EXISTS idx_homework_submissions_student ON homework_submissions(school_id,student_id,submitted_at DESC);
CREATE TABLE IF NOT EXISTS homework_answers (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 submission_id uuid NOT NULL REFERENCES homework_submissions(id) ON DELETE CASCADE,
 question_id uuid NOT NULL REFERENCES homework_questions(id) ON DELETE CASCADE,
 answer_text text NOT NULL DEFAULT '',
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(submission_id,question_id)
);
CREATE INDEX IF NOT EXISTS idx_homework_questions_order ON homework_questions(homework_id,position);

-- Preserve student questions and homework submissions/grades on account removal.
DO $student_academic_history$
BEGIN
 IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname='student_questions_student_id_fkey' AND conrelid='student_questions'::regclass) THEN
   ALTER TABLE student_questions DROP CONSTRAINT student_questions_student_id_fkey;
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='fk_student_questions_student_history' AND conrelid='student_questions'::regclass) THEN
   ALTER TABLE student_questions ADD CONSTRAINT fk_student_questions_student_history
    FOREIGN KEY(student_id) REFERENCES users(id) ON DELETE RESTRICT;
 END IF;
 IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname='homework_submissions_student_id_fkey' AND conrelid='homework_submissions'::regclass) THEN
   ALTER TABLE homework_submissions DROP CONSTRAINT homework_submissions_student_id_fkey;
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='fk_homework_submissions_student_history' AND conrelid='homework_submissions'::regclass) THEN
   ALTER TABLE homework_submissions ADD CONSTRAINT fk_homework_submissions_student_history
    FOREIGN KEY(student_id) REFERENCES users(id) ON DELETE RESTRICT;
 END IF;
END $student_academic_history$;

-- Retain lesson conversations and graded homework when parent content is removed.
DO $learning_record_retention$
BEGIN
 IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname='lesson_conversations_lesson_id_fkey' AND conrelid='lesson_conversations'::regclass) THEN
   ALTER TABLE lesson_conversations DROP CONSTRAINT lesson_conversations_lesson_id_fkey;
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='fk_lesson_conversations_lesson_history' AND conrelid='lesson_conversations'::regclass) THEN
   ALTER TABLE lesson_conversations ADD CONSTRAINT fk_lesson_conversations_lesson_history
    FOREIGN KEY(lesson_id) REFERENCES teacher_lesson_sessions(id) ON DELETE RESTRICT;
 END IF;
 IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname='lesson_homework_lesson_id_fkey' AND conrelid='lesson_homework'::regclass) THEN
   ALTER TABLE lesson_homework DROP CONSTRAINT lesson_homework_lesson_id_fkey;
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='fk_lesson_homework_lesson_history' AND conrelid='lesson_homework'::regclass) THEN
   ALTER TABLE lesson_homework ADD CONSTRAINT fk_lesson_homework_lesson_history
    FOREIGN KEY(lesson_id) REFERENCES teacher_lesson_sessions(id) ON DELETE RESTRICT;
 END IF;
 IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname='homework_submissions_homework_id_fkey' AND conrelid='homework_submissions'::regclass) THEN
   ALTER TABLE homework_submissions DROP CONSTRAINT homework_submissions_homework_id_fkey;
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='fk_homework_submissions_homework_history' AND conrelid='homework_submissions'::regclass) THEN
   ALTER TABLE homework_submissions ADD CONSTRAINT fk_homework_submissions_homework_history
    FOREIGN KEY(homework_id) REFERENCES lesson_homework(id) ON DELETE RESTRICT;
 END IF;
 IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname='homework_answers_question_id_fkey' AND conrelid='homework_answers'::regclass) THEN
   ALTER TABLE homework_answers DROP CONSTRAINT homework_answers_question_id_fkey;
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='fk_homework_answers_question_history' AND conrelid='homework_answers'::regclass) THEN
   ALTER TABLE homework_answers ADD CONSTRAINT fk_homework_answers_question_history
    FOREIGN KEY(question_id) REFERENCES homework_questions(id) ON DELETE RESTRICT;
 END IF;
END $learning_record_retention$;
-- Per-school academic stages and ordered grade levels. Deactivate instead of deleting to preserve history.
CREATE TABLE IF NOT EXISTS school_academic_stages (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 school_id uuid NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
 name text NOT NULL,
 position integer NOT NULL DEFAULT 0,
 is_active boolean NOT NULL DEFAULT true,
 UNIQUE(school_id,name),
 UNIQUE(id,school_id)
);
CREATE TABLE IF NOT EXISTS school_grade_levels (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 school_id uuid NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
 stage_id uuid NOT NULL,
 name text NOT NULL,
 position integer NOT NULL DEFAULT 0,
 is_active boolean NOT NULL DEFAULT true,
 FOREIGN KEY(stage_id,school_id) REFERENCES school_academic_stages(id,school_id) ON DELETE RESTRICT
);
-- Grade labels may repeat across stages, but remain unique within each stage.
ALTER TABLE school_grade_levels DROP CONSTRAINT IF EXISTS school_grade_levels_school_id_name_key;
CREATE UNIQUE INDEX IF NOT EXISTS uq_school_grade_levels_stage_name ON school_grade_levels(stage_id,name);
CREATE INDEX IF NOT EXISTS idx_school_grade_levels_order ON school_grade_levels(school_id,is_active,stage_id,position);

-- One current academic year per school; preserve old assignments and lessons by year.
INSERT INTO school_academic_year_settings(school_id,academic_year)
SELECT sc.id,COALESCE((SELECT e.academic_year FROM enrollments e WHERE e.school_id=sc.id AND e.status='active' ORDER BY e.academic_year DESC LIMIT 1),'2026-2027') FROM schools sc ON CONFLICT(school_id) DO NOTHING;
ALTER TABLE teacher_assignment_grades ADD COLUMN IF NOT EXISTS academic_year text;
UPDATE teacher_assignment_grades ag SET academic_year=COALESCE((SELECT st.academic_year FROM teacher_assignments ta JOIN school_academic_year_settings st ON st.school_id=ta.school_id WHERE ta.id=ag.assignment_id),'2026-2027') WHERE ag.academic_year IS NULL;
ALTER TABLE teacher_assignment_grades ALTER COLUMN academic_year SET NOT NULL;
ALTER TABLE teacher_lesson_sessions ADD COLUMN IF NOT EXISTS academic_year text;
UPDATE teacher_lesson_sessions s SET academic_year=COALESCE((SELECT ag.academic_year FROM teacher_assignment_grades ag WHERE ag.assignment_id=s.assignment_id AND ag.book_id=s.book_id AND ag.grade=s.grade AND ag.section IS NOT DISTINCT FROM s.section ORDER BY ag.created_at DESC LIMIT 1),(SELECT st.academic_year FROM school_academic_year_settings st WHERE st.school_id=s.school_id),'2026-2027') WHERE s.academic_year IS NULL;
ALTER TABLE teacher_lesson_sessions ALTER COLUMN academic_year SET NOT NULL;
DROP INDEX IF EXISTS uq_assignment_grade_book_section;
CREATE UNIQUE INDEX IF NOT EXISTS uq_assignment_grade_book_section_year ON teacher_assignment_grades(assignment_id,grade,book_id,COALESCE(section,''),academic_year);
CREATE INDEX IF NOT EXISTS idx_assignment_grade_year_scope ON teacher_assignment_grades(assignment_id,academic_year,status,grade,section);
CREATE INDEX IF NOT EXISTS idx_sessions_year_scope ON teacher_lesson_sessions(school_id,academic_year,grade,section,status);
ALTER TABLE teacher_assignment_grades ALTER COLUMN academic_year DROP DEFAULT;
ALTER TABLE teacher_lesson_sessions ALTER COLUMN academic_year DROP DEFAULT;
CREATE OR REPLACE FUNCTION set_assignment_grade_academic_year()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.academic_year IS NULL THEN
  SELECT ay.academic_year INTO NEW.academic_year
  FROM teacher_assignments ta
  JOIN school_academic_year_settings ay ON ay.school_id=ta.school_id
  WHERE ta.id=NEW.assignment_id;
 END IF;
 IF NEW.academic_year IS NULL THEN NEW.academic_year := '2026-2027'; END IF;
 RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_assignment_grade_academic_year ON teacher_assignment_grades;
CREATE TRIGGER trg_assignment_grade_academic_year BEFORE INSERT ON teacher_assignment_grades
FOR EACH ROW EXECUTE FUNCTION set_assignment_grade_academic_year();
CREATE OR REPLACE FUNCTION set_lesson_session_academic_year()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.academic_year IS NULL THEN
  SELECT academic_year INTO NEW.academic_year FROM school_academic_year_settings WHERE school_id=NEW.school_id;
 END IF;
 IF NEW.academic_year IS NULL THEN NEW.academic_year := '2026-2027'; END IF;
 RETURN NEW;
END;
$$;
DROP TRIGGER IF EXISTS trg_lesson_session_academic_year ON teacher_lesson_sessions;
CREATE TRIGGER trg_lesson_session_academic_year BEFORE INSERT ON teacher_lesson_sessions
FOR EACH ROW EXECUTE FUNCTION set_lesson_session_academic_year();


-- Independent assessment system: monthly, midterm and end-of-year exams.
-- Assessment records are year-scoped and retained as academic history.
CREATE TABLE IF NOT EXISTS assessments (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 school_id uuid NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
 academic_year text NOT NULL,
 teacher_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 assignment_id uuid NOT NULL REFERENCES teacher_assignments(id) ON DELETE RESTRICT,
 book_id uuid NOT NULL REFERENCES books(id) ON DELETE RESTRICT,
 grade text NOT NULL,
 section text,
 assessment_type text NOT NULL CHECK(assessment_type IN ('monthly','midterm','final')),
 period_label text NOT NULL DEFAULT '',
 term text NOT NULL DEFAULT '',
 title text NOT NULL CHECK(length(trim(title)) BETWEEN 1 AND 240),
 instructions text NOT NULL DEFAULT '',
 delivery_mode text NOT NULL DEFAULT 'online' CHECK(delivery_mode IN ('online','paper','both')),
 duration_minutes integer CHECK(duration_minutes IS NULL OR duration_minutes BETWEEN 1 AND 600),
 max_score numeric(8,2) NOT NULL DEFAULT 100 CHECK(max_score > 0),
 max_attempts integer NOT NULL DEFAULT 1 CHECK(max_attempts BETWEEN 1 AND 10),
 starts_at timestamptz,
 ends_at timestamptz,
 status text NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','published','closed','archived')),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK(ends_at IS NULL OR starts_at IS NULL OR ends_at > starts_at),
 UNIQUE(id,school_id,academic_year)
);
CREATE INDEX IF NOT EXISTS idx_assessments_school_year_scope
 ON assessments(school_id,academic_year,grade,section,assessment_type,status);
CREATE INDEX IF NOT EXISTS idx_assessments_teacher_year
 ON assessments(school_id,teacher_id,academic_year,status,created_at DESC);

CREATE TABLE IF NOT EXISTS assessment_questions (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 assessment_id uuid NOT NULL REFERENCES assessments(id) ON DELETE RESTRICT,
 question_text text NOT NULL CHECK(length(trim(question_text)) BETWEEN 1 AND 5000),
 question_type text NOT NULL CHECK(question_type IN ('multiple_choice','true_false','short_answer','essay')),
 options jsonb NOT NULL DEFAULT '[]'::jsonb CHECK(jsonb_typeof(options)='array'),
 correct_answer text,
 points numeric(8,2) NOT NULL CHECK(points > 0),
 position integer NOT NULL CHECK(position > 0),
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(assessment_id,position)
);
CREATE INDEX IF NOT EXISTS idx_assessment_questions_order
 ON assessment_questions(assessment_id,position);

CREATE TABLE IF NOT EXISTS assessment_attempts (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 assessment_id uuid NOT NULL REFERENCES assessments(id) ON DELETE RESTRICT,
 school_id uuid NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
 academic_year text NOT NULL,
 student_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 attempt_number integer NOT NULL CHECK(attempt_number BETWEEN 1 AND 10),
 status text NOT NULL DEFAULT 'in_progress' CHECK(status IN ('in_progress','submitted','graded','voided')),
 started_at timestamptz NOT NULL DEFAULT now(),
 submitted_at timestamptz,
 score numeric(8,2),
 graded_by uuid REFERENCES users(id) ON DELETE SET NULL,
 graded_at timestamptz,
 feedback text NOT NULL DEFAULT '',
 UNIQUE(assessment_id,student_id,attempt_number),
 UNIQUE(id,assessment_id,student_id),
 CHECK(score IS NULL OR score >= 0)
);
CREATE INDEX IF NOT EXISTS idx_assessment_attempts_student_year
 ON assessment_attempts(school_id,student_id,academic_year,started_at DESC);
CREATE INDEX IF NOT EXISTS idx_assessment_attempts_assessment
 ON assessment_attempts(assessment_id,status,submitted_at);

CREATE TABLE IF NOT EXISTS assessment_answers (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 attempt_id uuid NOT NULL REFERENCES assessment_attempts(id) ON DELETE RESTRICT,
 question_id uuid NOT NULL REFERENCES assessment_questions(id) ON DELETE RESTRICT,
 answer_text text NOT NULL DEFAULT '',
 awarded_points numeric(8,2) CHECK(awarded_points IS NULL OR awarded_points >= 0),
 feedback text NOT NULL DEFAULT '',
 graded_by uuid REFERENCES users(id) ON DELETE SET NULL,
 graded_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(attempt_id,question_id)
);
CREATE INDEX IF NOT EXISTS idx_assessment_answers_attempt
 ON assessment_answers(attempt_id);

-- One published result per student and assessment. Paper marks and approved
-- online results share this ledger while attempts and answers remain separate.
CREATE TABLE IF NOT EXISTS assessment_results (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 assessment_id uuid NOT NULL REFERENCES assessments(id) ON DELETE RESTRICT,
 school_id uuid NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
 academic_year text NOT NULL,
 student_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 attempt_id uuid REFERENCES assessment_attempts(id) ON DELETE RESTRICT,
 result_source text NOT NULL CHECK(result_source IN ('online','paper')),
 score numeric(8,2) NOT NULL CHECK(score >= 0),
 max_score numeric(8,2) NOT NULL CHECK(max_score > 0 AND score <= max_score),
 feedback text NOT NULL DEFAULT '',
 recorded_by uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 teacher_approved boolean NOT NULL DEFAULT false,
 teacher_approved_by uuid REFERENCES users(id) ON DELETE RESTRICT,
 teacher_approved_at timestamptz,
 recorded_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(assessment_id,student_id),
 CHECK((result_source='online' AND attempt_id IS NOT NULL) OR (result_source='paper' AND attempt_id IS NULL))
);
CREATE INDEX IF NOT EXISTS idx_assessment_results_student_year
 ON assessment_results(school_id,student_id,academic_year,recorded_at DESC);
CREATE INDEX IF NOT EXISTS idx_assessment_results_assessment
 ON assessment_results(assessment_id,school_id,academic_year);
-- Existing auto-graded results remain pending until a teacher reviews them.
ALTER TABLE assessment_results ADD COLUMN IF NOT EXISTS teacher_approved boolean NOT NULL DEFAULT false;
ALTER TABLE assessment_results ADD COLUMN IF NOT EXISTS teacher_approved_by uuid REFERENCES users(id) ON DELETE RESTRICT;
ALTER TABLE assessment_results ADD COLUMN IF NOT EXISTS teacher_approved_at timestamptz;
DO $assessment_result_approval_check$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='assessment_result_teacher_approval_check' AND conrelid='assessment_results'::regclass) THEN
  ALTER TABLE assessment_results ADD CONSTRAINT assessment_result_teacher_approval_check
   CHECK((teacher_approved=false) OR (teacher_approved_by IS NOT NULL AND teacher_approved_at IS NOT NULL));
 END IF;
END
$assessment_result_approval_check$;

-- Per-assessment administrative release for midterm/final result emails.
-- No student email address is stored in this table or elsewhere.
CREATE TABLE IF NOT EXISTS assessment_email_releases (
 assessment_id uuid PRIMARY KEY REFERENCES assessments(id) ON DELETE RESTRICT,
 school_id uuid NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
 approved boolean NOT NULL DEFAULT false,
 approved_by uuid REFERENCES users(id) ON DELETE SET NULL,
 approved_at timestamptz,
 updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK((approved=false) OR (approved_by IS NOT NULL AND approved_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_assessment_email_releases_school
 ON assessment_email_releases(school_id,approved,updated_at DESC);

-- Delivery audit contains no recipient address or message body.
CREATE TABLE IF NOT EXISTS assessment_email_delivery_logs (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 assessment_id uuid NOT NULL REFERENCES assessments(id) ON DELETE RESTRICT,
 result_id uuid NOT NULL REFERENCES assessment_results(id) ON DELETE RESTRICT,
 school_id uuid NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
 student_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 status text NOT NULL CHECK(status IN ('queued','sent','failed')),
 provider text NOT NULL DEFAULT 'brevo',
 provider_message_id text,
 failure_code text,
 requested_at timestamptz NOT NULL DEFAULT now(),
 sent_at timestamptz
);
CREATE INDEX IF NOT EXISTS idx_assessment_email_delivery_student
 ON assessment_email_delivery_logs(school_id,student_id,requested_at DESC);
CREATE INDEX IF NOT EXISTS idx_assessment_email_delivery_result
 ON assessment_email_delivery_logs(result_id,status,requested_at DESC);

-- Prevent cross-school, cross-year and cross-class assessment ownership.
DO $assessment_scope_constraints$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='fk_assessment_assignment_scope' AND conrelid='assessments'::regclass) THEN
  ALTER TABLE assessments ADD CONSTRAINT fk_assessment_assignment_scope
   FOREIGN KEY(assignment_id,school_id,teacher_id)
   REFERENCES teacher_assignments(id,school_id,teacher_id) NOT VALID;
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='fk_assessment_book_school' AND conrelid='assessments'::regclass) THEN
  ALTER TABLE assessments ADD CONSTRAINT fk_assessment_book_school
   FOREIGN KEY(book_id,school_id) REFERENCES books(id,school_id) NOT VALID;
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='fk_assessment_attempt_scope' AND conrelid='assessment_attempts'::regclass) THEN
  ALTER TABLE assessment_attempts ADD CONSTRAINT fk_assessment_attempt_scope
   FOREIGN KEY(assessment_id,school_id,academic_year) REFERENCES assessments(id,school_id,academic_year) NOT VALID;
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='fk_assessment_result_scope' AND conrelid='assessment_results'::regclass) THEN
  ALTER TABLE assessment_results ADD CONSTRAINT fk_assessment_result_scope
   FOREIGN KEY(assessment_id,school_id,academic_year) REFERENCES assessments(id,school_id,academic_year) NOT VALID;
 END IF;
END $assessment_scope_constraints$;

-- Add stable grade-level identity to every academic scope. Legacy rows are
-- backfilled only when the stage/grade match is unambiguous; ambiguous history
-- remains intact with a NULL grade_level_id for explicit administrative review.
CREATE UNIQUE INDEX IF NOT EXISTS uq_school_grade_levels_id_school ON school_grade_levels(id,school_id);
ALTER TABLE books ADD COLUMN IF NOT EXISTS grade_level_id uuid;
ALTER TABLE enrollments ADD COLUMN IF NOT EXISTS grade_level_id uuid;
ALTER TABLE teacher_assignment_grades ADD COLUMN IF NOT EXISTS grade_level_id uuid;
ALTER TABLE teacher_lesson_sessions ADD COLUMN IF NOT EXISTS grade_level_id uuid;
ALTER TABLE assessments ADD COLUMN IF NOT EXISTS grade_level_id uuid;
DO $grade_level_fk$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='fk_books_grade_level_school' AND conrelid='books'::regclass) THEN
  ALTER TABLE books ADD CONSTRAINT fk_books_grade_level_school FOREIGN KEY(grade_level_id,school_id) REFERENCES school_grade_levels(id,school_id) ON DELETE RESTRICT NOT VALID;
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='fk_enrollments_grade_level_school' AND conrelid='enrollments'::regclass) THEN
  ALTER TABLE enrollments ADD CONSTRAINT fk_enrollments_grade_level_school FOREIGN KEY(grade_level_id,school_id) REFERENCES school_grade_levels(id,school_id) ON DELETE RESTRICT NOT VALID;
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='fk_assignment_grades_grade_level_school' AND conrelid='teacher_assignment_grades'::regclass) THEN
  ALTER TABLE teacher_assignment_grades ADD CONSTRAINT fk_assignment_grades_grade_level_school FOREIGN KEY(grade_level_id) REFERENCES school_grade_levels(id) ON DELETE RESTRICT NOT VALID;
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='fk_lesson_sessions_grade_level_school' AND conrelid='teacher_lesson_sessions'::regclass) THEN
  ALTER TABLE teacher_lesson_sessions ADD CONSTRAINT fk_lesson_sessions_grade_level_school FOREIGN KEY(grade_level_id,school_id) REFERENCES school_grade_levels(id,school_id) ON DELETE RESTRICT NOT VALID;
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='fk_assessments_grade_level_school' AND conrelid='assessments'::regclass) THEN
  ALTER TABLE assessments ADD CONSTRAINT fk_assessments_grade_level_school FOREIGN KEY(grade_level_id,school_id) REFERENCES school_grade_levels(id,school_id) ON DELETE RESTRICT NOT VALID;
 END IF;
END $grade_level_fk$;
-- Resolve enrollment history using its stored stage snapshot, never grade name alone.
UPDATE enrollments e SET grade_level_id=g.id
FROM school_academic_stages s JOIN school_grade_levels g ON g.stage_id=s.id AND g.school_id=s.school_id
WHERE e.grade_level_id IS NULL AND s.school_id=e.school_id
 AND lower(trim(s.name))=lower(trim(e.stage_name))
 AND lower(trim(g.name))=lower(trim(e.grade));
-- Resolve books only when a grade label identifies exactly one grade level in the school.
WITH unique_book_grades AS (
 SELECT school_id,lower(trim(name)) AS grade_key,min(id::text)::uuid AS grade_level_id
 FROM school_grade_levels GROUP BY school_id,lower(trim(name)) HAVING count(*)=1
)
UPDATE books b SET grade_level_id=u.grade_level_id
FROM unique_book_grades u
WHERE b.grade_level_id IS NULL AND b.school_id=u.school_id AND lower(trim(b.grade))=u.grade_key;
-- Assignment rows inherit the book's resolved grade identity, otherwise only an
-- unambiguous school-wide grade label is eligible for automatic backfill.
UPDATE teacher_assignment_grades ag SET grade_level_id=b.grade_level_id
FROM books b WHERE ag.grade_level_id IS NULL AND b.id=ag.book_id AND b.grade_level_id IS NOT NULL;
WITH unique_assignment_grades AS (
 SELECT ta.school_id,lower(trim(ag.grade)) AS grade_key,min(g.id::text)::uuid AS grade_level_id
 FROM teacher_assignment_grades ag JOIN teacher_assignments ta ON ta.id=ag.assignment_id
 JOIN school_grade_levels g ON g.school_id=ta.school_id AND lower(trim(g.name))=lower(trim(ag.grade))
 WHERE ag.grade_level_id IS NULL GROUP BY ta.school_id,lower(trim(ag.grade)) HAVING count(DISTINCT g.id)=1
)
UPDATE teacher_assignment_grades ag SET grade_level_id=u.grade_level_id
FROM teacher_assignments ta, unique_assignment_grades u
WHERE ta.id=ag.assignment_id AND u.school_id=ta.school_id
 AND u.grade_key=lower(trim(ag.grade)) AND ag.grade_level_id IS NULL;
-- Propagate only already-resolved assignment identity to dependent historical records.
UPDATE teacher_lesson_sessions s SET grade_level_id=ag.grade_level_id
FROM teacher_assignment_grades ag
WHERE s.grade_level_id IS NULL AND ag.assignment_id=s.assignment_id AND ag.book_id=s.book_id
 AND ag.grade=s.grade AND ag.section IS NOT DISTINCT FROM s.section AND ag.academic_year=s.academic_year
 AND ag.grade_level_id IS NOT NULL;
UPDATE assessments a SET grade_level_id=ag.grade_level_id
FROM teacher_assignment_grades ag
WHERE a.grade_level_id IS NULL AND ag.assignment_id=a.assignment_id AND ag.book_id=a.book_id
 AND ag.grade=a.grade AND ag.section IS NOT DISTINCT FROM a.section AND ag.academic_year=a.academic_year
 AND ag.grade_level_id IS NOT NULL;
-- Dynamic compatibility view: no audience snapshots are stored. Current active
-- enrollments determine access; students with existing historical results or
-- attempts remain visible to school reports without becoming eligible for new attempts.
-- Remove only the obsolete audience snapshot storage and publication lock.
-- Assessment rows, questions, attempts, answers and results are not touched.
DROP TRIGGER IF EXISTS trg_snapshot_assessment_audience ON assessments;
DROP FUNCTION IF EXISTS snapshot_assessment_audience();
ALTER TABLE assessments DROP COLUMN IF EXISTS audience_locked_at;
DO $remove_assessment_audience_storage$
DECLARE object_kind "char";
BEGIN
 SELECT relkind INTO object_kind FROM pg_class
  WHERE oid=to_regclass('public.assessment_audience');
 IF object_kind IN ('r','p') THEN
  DROP TABLE public.assessment_audience;
 END IF;
END
$remove_assessment_audience_storage$;

CREATE OR REPLACE VIEW assessment_audience AS
SELECT a.id AS assessment_id,a.school_id,a.academic_year,en.student_id,
 a.grade AS grade_snapshot,a.grade_level_id AS grade_level_id_snapshot,
 a.section AS section_snapshot,COALESCE(en.stage_name,'') AS stage_name_snapshot,
 en.status AS enrollment_status_snapshot,a.created_at AS included_at
FROM assessments a
JOIN enrollments en ON en.school_id=a.school_id AND en.academic_year=a.academic_year
 AND en.grade=a.grade AND (a.grade_level_id IS NULL OR en.grade_level_id=a.grade_level_id)
 AND en.section IS NOT DISTINCT FROM a.section AND en.status='active'
JOIN users u ON u.id=en.student_id AND u.school_id=en.school_id
 AND u.role='student' AND u.is_active=true
WHERE a.status IN ('published','closed','archived')
UNION
SELECT a.id,a.school_id,a.academic_year,z.student_id,a.grade,a.grade_level_id,
 a.section,COALESCE(en.stage_name,''),COALESCE(en.status,'completed'),z.recorded_at
FROM assessments a
JOIN assessment_results z ON z.assessment_id=a.id AND z.school_id=a.school_id
 AND z.academic_year=a.academic_year
LEFT JOIN enrollments en ON en.school_id=a.school_id AND en.student_id=z.student_id
 AND en.academic_year=a.academic_year
JOIN users u ON u.id=z.student_id AND u.school_id=z.school_id
 AND u.role='student'
WHERE a.status IN ('published','closed','archived')
 AND NOT EXISTS (SELECT 1 FROM enrollments current_en
  WHERE current_en.school_id=a.school_id AND current_en.student_id=z.student_id
   AND current_en.academic_year=a.academic_year AND current_en.grade=a.grade
   AND (a.grade_level_id IS NULL OR current_en.grade_level_id=a.grade_level_id)
   AND current_en.section IS NOT DISTINCT FROM a.section AND current_en.status='active')
UNION
SELECT a.id,a.school_id,a.academic_year,t.student_id,a.grade,a.grade_level_id,
 a.section,COALESCE(en.stage_name,''),COALESCE(en.status,'completed'),COALESCE(t.submitted_at,t.started_at,a.created_at)
FROM assessments a
JOIN assessment_attempts t ON t.assessment_id=a.id AND t.school_id=a.school_id
 AND t.academic_year=a.academic_year
LEFT JOIN enrollments en ON en.school_id=a.school_id AND en.student_id=t.student_id
 AND en.academic_year=a.academic_year
JOIN users u ON u.id=t.student_id AND u.school_id=t.school_id
 AND u.role='student'
WHERE a.status IN ('published','closed','archived')
 AND NOT EXISTS (SELECT 1 FROM enrollments current_en
  WHERE current_en.school_id=a.school_id AND current_en.student_id=t.student_id
   AND current_en.academic_year=a.academic_year AND current_en.grade=a.grade
   AND (a.grade_level_id IS NULL OR current_en.grade_level_id=a.grade_level_id)
   AND current_en.section IS NOT DISTINCT FROM a.section AND current_en.status='active')
 AND NOT EXISTS (SELECT 1 FROM assessment_results z
  WHERE z.assessment_id=a.id AND z.school_id=a.school_id
   AND z.academic_year=a.academic_year AND z.student_id=t.student_id);

-- Stage-aware uniqueness for new assignments; retain a separate legacy key for
-- unresolved historical rows so existing records are never deleted or merged.
DROP INDEX IF EXISTS uq_assignment_grade_book_section_year;
CREATE UNIQUE INDEX IF NOT EXISTS uq_assignment_grade_level_book_section_year
 ON teacher_assignment_grades(assignment_id,grade_level_id,book_id,COALESCE(section,''),academic_year)
 WHERE grade_level_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_assignment_grade_legacy_book_section_year
 ON teacher_assignment_grades(assignment_id,grade,book_id,COALESCE(section,''),academic_year)
 WHERE grade_level_id IS NULL;
CREATE INDEX IF NOT EXISTS idx_assignment_grade_level_year_scope
 ON teacher_assignment_grades(assignment_id,grade_level_id,academic_year,status)
 WHERE grade_level_id IS NOT NULL;
CREATE OR REPLACE FUNCTION validate_assignment_grade_level_scope()
RETURNS trigger LANGUAGE plpgsql AS $grade_level_scope$
DECLARE assignment_school uuid; book_level uuid; level_name text; level_school uuid;
BEGIN
 IF NEW.grade_level_id IS NULL THEN RETURN NEW; END IF;
 SELECT school_id INTO assignment_school FROM teacher_assignments WHERE id=NEW.assignment_id;
 SELECT grade_level_id,school_id INTO book_level,level_school FROM books WHERE id=NEW.book_id;
 SELECT name INTO level_name FROM school_grade_levels WHERE id=NEW.grade_level_id AND school_id=assignment_school;
 IF assignment_school IS NULL OR level_name IS NULL OR level_school IS DISTINCT FROM assignment_school THEN
  RAISE EXCEPTION 'assignment_grade_level_school_mismatch' USING ERRCODE='23514';
 END IF;
 IF lower(trim(level_name))<>lower(trim(NEW.grade)) THEN
  RAISE EXCEPTION 'assignment_grade_level_name_mismatch' USING ERRCODE='23514';
 END IF;
 IF book_level IS DISTINCT FROM NEW.grade_level_id THEN
  RAISE EXCEPTION 'assignment_book_grade_level_mismatch' USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $grade_level_scope$;
DROP TRIGGER IF EXISTS trg_validate_assignment_grade_level_scope ON teacher_assignment_grades;
CREATE TRIGGER trg_validate_assignment_grade_level_scope
 BEFORE INSERT OR UPDATE OF assignment_id,grade_level_id,book_id,grade
 ON teacher_assignment_grades FOR EACH ROW
 EXECUTE FUNCTION validate_assignment_grade_level_scope();

-- Central academic-term templates managed only by the platform super administrator.
CREATE TABLE IF NOT EXISTS academic_term_templates (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 name text NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 80),
 term_order integer NOT NULL DEFAULT 1 CHECK(term_order BETWEEN 1 AND 20),
 is_active boolean NOT NULL DEFAULT true,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_academic_term_templates_name_ci
 ON academic_term_templates(lower(name));
DO $academic_template_order$
BEGIN
 IF NOT EXISTS (
  SELECT 1 FROM pg_constraint
  WHERE conname='uq_academic_term_templates_order'
   AND conrelid='academic_term_templates'::regclass
 ) THEN
  DROP INDEX IF EXISTS uq_academic_term_templates_order;
  ALTER TABLE academic_term_templates
   ADD CONSTRAINT uq_academic_term_templates_order
   UNIQUE(term_order) DEFERRABLE INITIALLY IMMEDIATE;
 END IF;
END $academic_template_order$;
INSERT INTO academic_term_templates(name,term_order,is_active)
SELECT seed.name,seed.term_order,true
FROM (VALUES ('الفصل الأول',1),('الفصل الثاني',2)) AS seed(name,term_order)
WHERE NOT EXISTS (
 SELECT 1 FROM academic_term_templates existing
 WHERE existing.name=seed.name OR existing.term_order=seed.term_order
);

-- School-owned academic terms. Terms are manually managed and closed by the school.
CREATE TABLE IF NOT EXISTS school_academic_terms (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 school_id uuid NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
 academic_year text NOT NULL,
 name text NOT NULL CHECK(length(trim(name)) BETWEEN 1 AND 80),
 term_order integer NOT NULL DEFAULT 1 CHECK(term_order BETWEEN 1 AND 20),
 status text NOT NULL DEFAULT 'open' CHECK(status IN ('open','closed')),
 created_by uuid REFERENCES users(id) ON DELETE SET NULL,
 closed_by uuid REFERENCES users(id) ON DELETE SET NULL,
 closed_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(school_id,academic_year,name),
 UNIQUE(id,school_id,academic_year),
 CHECK((status='open' AND closed_at IS NULL) OR (status='closed' AND closed_at IS NOT NULL))
);
CREATE INDEX IF NOT EXISTS idx_school_academic_terms_scope
 ON school_academic_terms(school_id,academic_year,status,term_order);

ALTER TABLE teacher_lesson_sessions ADD COLUMN IF NOT EXISTS academic_term_id uuid;
ALTER TABLE assessments ADD COLUMN IF NOT EXISTS academic_term_id uuid;
DO $academic_term_links$
BEGIN
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='fk_teacher_lesson_term_scope' AND conrelid='teacher_lesson_sessions'::regclass) THEN
  ALTER TABLE teacher_lesson_sessions ADD CONSTRAINT fk_teacher_lesson_term_scope
   FOREIGN KEY(academic_term_id,school_id,academic_year)
   REFERENCES school_academic_terms(id,school_id,academic_year) ON DELETE RESTRICT;
 END IF;
 IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='fk_assessment_term_scope' AND conrelid='assessments'::regclass) THEN
  ALTER TABLE assessments ADD CONSTRAINT fk_assessment_term_scope
   FOREIGN KEY(academic_term_id,school_id,academic_year)
   REFERENCES school_academic_terms(id,school_id,academic_year) ON DELETE RESTRICT;
 END IF;
END $academic_term_links$;
CREATE INDEX IF NOT EXISTS idx_teacher_lessons_term ON teacher_lesson_sessions(school_id,academic_year,academic_term_id);
CREATE INDEX IF NOT EXISTS idx_assessments_term ON assessments(school_id,academic_year,academic_term_id);

-- Interactive science lab activities generated from teacher-authored lesson content.
CREATE TABLE IF NOT EXISTS lab_ai_generation_usage (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 school_id uuid NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
 teacher_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 usage_date date NOT NULL DEFAULT CURRENT_DATE,
 requests integer NOT NULL DEFAULT 0 CHECK(requests BETWEEN 0 AND 100),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(school_id,teacher_id,usage_date)
);
CREATE TABLE IF NOT EXISTS lab_activities (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 school_id uuid NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
 lesson_id uuid NOT NULL REFERENCES teacher_lesson_sessions(id) ON DELETE CASCADE,
 assignment_id uuid NOT NULL REFERENCES teacher_assignments(id) ON DELETE RESTRICT,
 teacher_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 title text NOT NULL CHECK(length(trim(title)) BETWEEN 2 AND 120),
 instructions text NOT NULL CHECK(length(trim(instructions)) BETWEEN 10 AND 4000),
 questions jsonb NOT NULL CHECK(CASE WHEN jsonb_typeof(questions)='array' THEN jsonb_array_length(questions) BETWEEN 4 AND 8 ELSE false END),
 ai_model text NOT NULL,
 status text NOT NULL DEFAULT 'draft' CHECK(status IN ('draft','published')),
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(id,school_id,lesson_id)
);
CREATE INDEX IF NOT EXISTS idx_lab_activities_lesson
 ON lab_activities(school_id,lesson_id,teacher_id,status,created_at);
CREATE TABLE IF NOT EXISTS lab_attempts (
 id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 activity_id uuid NOT NULL REFERENCES lab_activities(id) ON DELETE RESTRICT,
 school_id uuid NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
 student_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 answers jsonb NOT NULL DEFAULT '[]'::jsonb CHECK(jsonb_typeof(answers)='array'),
 status text NOT NULL DEFAULT 'in_progress' CHECK(status IN ('in_progress','completed')),
 score integer CHECK(score IS NULL OR score >= 0),
 max_score integer CHECK(max_score IS NULL OR max_score > 0),
 student_report text NOT NULL DEFAULT '',
 started_at timestamptz NOT NULL DEFAULT now(),
 completed_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE(activity_id,student_id),
 CHECK((status='in_progress' AND completed_at IS NULL) OR (status='completed' AND completed_at IS NOT NULL)),
 CHECK(score IS NULL OR max_score IS NULL OR score <= max_score)
);
CREATE INDEX IF NOT EXISTS idx_lab_attempts_teacher_reports
 ON lab_attempts(school_id,activity_id,status,completed_at DESC);


-- Curriculum book parts are first-class data and can be suggested by academic-term order.
ALTER TABLE books ADD COLUMN IF NOT EXISTS part_label text;
ALTER TABLE books ADD COLUMN IF NOT EXISTS part_order integer;
DO $book_part_backfill$
BEGIN
 IF EXISTS (SELECT 1 FROM information_schema.columns WHERE table_name='books' AND column_name='part_label') THEN
  UPDATE books
  SET part_label=trim(substring(title from '—[[:space:]]*(الجزء[[:space:]]+(الأول|الاول|الثاني|الثالث|الرابع|الخامس|السادس|السابع|الثامن|التاسع|العاشر))$')),
      part_order=CASE
       WHEN title ~ '—[[:space:]]*الجزء[[:space:]]*(الأول|الاول)$' THEN 1
       WHEN title ~ '—[[:space:]]*الجزء[[:space:]]*الثاني$' THEN 2
       WHEN title ~ '—[[:space:]]*الجزء[[:space:]]*الثالث$' THEN 3
       WHEN title ~ '—[[:space:]]*الجزء[[:space:]]*الرابع$' THEN 4
       WHEN title ~ '—[[:space:]]*الجزء[[:space:]]*الخامس$' THEN 5
       WHEN title ~ '—[[:space:]]*الجزء[[:space:]]*السادس$' THEN 6
       WHEN title ~ '—[[:space:]]*الجزء[[:space:]]*السابع$' THEN 7
       WHEN title ~ '—[[:space:]]*الجزء[[:space:]]*الثامن$' THEN 8
       WHEN title ~ '—[[:space:]]*الجزء[[:space:]]*التاسع$' THEN 9
       WHEN title ~ '—[[:space:]]*الجزء[[:space:]]*العاشر$' THEN 10
       ELSE part_order END
  WHERE part_order IS NULL AND title ~ '—[[:space:]]*الجزء[[:space:]]*(الأول|الاول|الثاني|الثالث|الرابع|الخامس|السادس|السابع|الثامن|التاسع|العاشر)$';
  UPDATE books
  SET title=regexp_replace(title,'[[:space:]]+—[[:space:]]*الجزء[[:space:]]*(الأول|الاول|الثاني|الثالث|الرابع|الخامس|السادس|السابع|الثامن|التاسع|العاشر)$','')
  WHERE part_order IS NOT NULL;
 END IF;
END $book_part_backfill$;
DO $book_part_check$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='books_part_order_range' AND conrelid='books'::regclass) THEN ALTER TABLE books ADD CONSTRAINT books_part_order_range CHECK(part_order IS NULL OR part_order BETWEEN 1 AND 20); END IF; END $book_part_check$;

ALTER TABLE teacher_assignment_grades ADD COLUMN IF NOT EXISTS academic_term_id uuid;
DO $assignment_term_fk$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='fk_assignment_grade_academic_term' AND conrelid='teacher_assignment_grades'::regclass) THEN ALTER TABLE teacher_assignment_grades ADD CONSTRAINT fk_assignment_grade_academic_term FOREIGN KEY(academic_term_id) REFERENCES school_academic_terms(id) ON DELETE RESTRICT NOT VALID; END IF; END $assignment_term_fk$;
CREATE UNIQUE INDEX IF NOT EXISTS uq_school_academic_terms_id_year ON school_academic_terms(id,academic_year);
DROP INDEX IF EXISTS uq_assignment_grade_level_book_section_year;
DROP INDEX IF EXISTS uq_assignment_grade_legacy_book_section_year;
CREATE UNIQUE INDEX IF NOT EXISTS uq_assignment_grade_level_book_section_year
 ON teacher_assignment_grades(assignment_id,grade_level_id,book_id,COALESCE(section,''),academic_year,academic_term_id)
 WHERE grade_level_id IS NOT NULL AND academic_term_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_assignment_grade_level_book_section_no_term
 ON teacher_assignment_grades(assignment_id,grade_level_id,book_id,COALESCE(section,''),academic_year)
 WHERE grade_level_id IS NOT NULL AND academic_term_id IS NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_assignment_grade_legacy_book_section_year
 ON teacher_assignment_grades(assignment_id,grade,book_id,COALESCE(section,''),academic_year,academic_term_id)
 WHERE grade_level_id IS NULL AND academic_term_id IS NOT NULL;
CREATE UNIQUE INDEX IF NOT EXISTS uq_assignment_grade_legacy_book_section_no_term
 ON teacher_assignment_grades(assignment_id,grade,book_id,COALESCE(section,''),academic_year)
 WHERE grade_level_id IS NULL AND academic_term_id IS NULL;

CREATE OR REPLACE FUNCTION validate_assignment_academic_term_scope()
RETURNS trigger LANGUAGE plpgsql AS $assignment_term_scope$
DECLARE assignment_school uuid; term_school uuid; term_year text; term_status text;
BEGIN
 IF NEW.academic_term_id IS NULL THEN RETURN NEW; END IF;
 SELECT school_id INTO assignment_school FROM teacher_assignments WHERE id=NEW.assignment_id;
 SELECT school_id,academic_year,status INTO term_school,term_year,term_status
 FROM school_academic_terms WHERE id=NEW.academic_term_id;
 IF assignment_school IS NULL OR term_school IS DISTINCT FROM assignment_school
    OR term_year IS DISTINCT FROM NEW.academic_year OR term_status IS DISTINCT FROM 'open' THEN
  RAISE EXCEPTION 'assignment academic term is unavailable for this school and year'
   USING ERRCODE='23514';
 END IF;
 RETURN NEW;
END $assignment_term_scope$;
DROP TRIGGER IF EXISTS trg_validate_assignment_academic_term_scope ON teacher_assignment_grades;
CREATE TRIGGER trg_validate_assignment_academic_term_scope
 BEFORE INSERT OR UPDATE OF assignment_id,academic_year,academic_term_id
 ON teacher_assignment_grades FOR EACH ROW
 EXECUTE FUNCTION validate_assignment_academic_term_scope();
CREATE INDEX IF NOT EXISTS idx_assignment_grade_term_scope
 ON teacher_assignment_grades(academic_term_id,academic_year,status);
`;
