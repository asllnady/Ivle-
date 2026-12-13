-- READ-ONLY pre-migration audit for the legacy school-owned curriculum migration.
-- Safe to run against the EXISTING database before deploying the new schema.
-- This script performs SELECTs only and ends with ROLLBACK.
BEGIN TRANSACTION READ ONLY;

-- 1) Classify every legacy book using the same ownership rules as the migration.
WITH assignment_owners AS (
  SELECT book_id,
         COUNT(DISTINCT school_id) AS school_count,
         MIN(school_id::text)::uuid AS sole_school_id
  FROM teacher_book_assignments
  GROUP BY book_id
),
classified AS (
  SELECT b.id AS book_id, b.title, b.created_by,
         COALESCE(ao.school_count, 0) AS assigned_school_count,
         ao.sole_school_id,
         u.school_id AS creator_school_id,
         CASE
           WHEN COALESCE(ao.school_count, 0) = 1 THEN 'SAFE_FROM_SINGLE_ASSIGNMENT_SCHOOL'
           WHEN COALESCE(ao.school_count, 0) > 1 THEN 'UNRESOLVED_CONFLICTING_ASSIGNMENT_SCHOOLS'
           WHEN u.school_id IS NOT NULL THEN 'SAFE_FROM_CREATOR_SCHOOL'
           ELSE 'UNRESOLVED_NO_OWNER'
         END AS ownership_result
  FROM books b
  LEFT JOIN assignment_owners ao ON ao.book_id = b.id
  LEFT JOIN users u ON u.id = b.created_by
)
SELECT ownership_result, COUNT(*) AS books_count
FROM classified
GROUP BY ownership_result
ORDER BY ownership_result;

-- 2) List books that will stop the migration. Resolve these manually before retrying.
WITH assignment_owners AS (
  SELECT book_id, COUNT(DISTINCT school_id) AS school_count,
         STRING_AGG(DISTINCT school_id::text, ', ' ORDER BY school_id::text) AS school_ids
  FROM teacher_book_assignments
  GROUP BY book_id
)
SELECT b.id AS book_id, b.title, b.created_by,
       COALESCE(ao.school_count, 0) AS assigned_school_count,
       ao.school_ids,
       u.school_id AS creator_school_id
FROM books b
LEFT JOIN assignment_owners ao ON ao.book_id = b.id
LEFT JOIN users u ON u.id = b.created_by
WHERE COALESCE(ao.school_count, 0) > 1
   OR (COALESCE(ao.school_count, 0) = 0 AND u.school_id IS NULL)
ORDER BY b.title, b.id;

-- 3) Show assignment-to-book school mismatches after applying the migration's ownership rules.
WITH assignment_owners AS (
  SELECT book_id, COUNT(DISTINCT school_id) AS school_count,
         MIN(school_id::text)::uuid AS sole_school_id
  FROM teacher_book_assignments
  GROUP BY book_id
),
effective_book_owner AS (
  SELECT b.id AS book_id,
         CASE
           WHEN COALESCE(ao.school_count, 0) = 1 THEN ao.sole_school_id
           WHEN COALESCE(ao.school_count, 0) = 0 THEN u.school_id
           ELSE NULL
         END AS effective_school_id
  FROM books b
  LEFT JOIN assignment_owners ao ON ao.book_id = b.id
  LEFT JOIN users u ON u.id = b.created_by
)
SELECT tba.book_id, b.title, tba.school_id AS assignment_school_id,
       ebo.effective_school_id AS book_school_id,
       tba.teacher_id
FROM teacher_book_assignments tba
JOIN books b ON b.id = tba.book_id
JOIN effective_book_owner ebo ON ebo.book_id = b.id
WHERE ebo.effective_school_id IS DISTINCT FROM tba.school_id
ORDER BY b.title, tba.book_id;

-- 4) Detect duplicate assignment-grade-book-section combinations that would
-- prevent creation of uq_assignment_grade_book_section.
SELECT assignment_id, grade, book_id, COALESCE(section, '') AS normalized_section,
       COUNT(*) AS duplicate_count,
       ARRAY_AGG(id ORDER BY id) AS row_ids
FROM teacher_assignment_grades
GROUP BY assignment_id, grade, book_id, COALESCE(section, '')
HAVING COUNT(*) > 1
ORDER BY duplicate_count DESC;

-- 5) Detect existing lesson sessions whose school/teacher do not match
-- their referenced teacher assignment. The new NOT VALID FK permits old rows,
-- but these should be reviewed before later constraint validation.
SELECT s.id AS lesson_session_id, s.assignment_id,
       s.school_id AS session_school_id, ta.school_id AS assignment_school_id,
       s.teacher_id AS session_teacher_id, ta.teacher_id AS assignment_teacher_id
FROM teacher_lesson_sessions s
LEFT JOIN teacher_assignments ta ON ta.id = s.assignment_id
WHERE ta.id IS NULL
   OR s.school_id IS DISTINCT FROM ta.school_id
   OR s.teacher_id IS DISTINCT FROM ta.teacher_id
ORDER BY s.created_at DESC;


-- 6) Check references whose foreign keys are changed from CASCADE to RESTRICT.
-- These checks should return zero rows before applying the migration.
SELECT 'lesson_conversations.student_id' AS relationship, lc.id AS record_id,
       lc.student_id AS missing_parent_id
FROM lesson_conversations lc LEFT JOIN users u ON u.id=lc.student_id
WHERE u.id IS NULL
UNION ALL
SELECT 'lesson_conversations.teacher_id', lc.id, lc.teacher_id
FROM lesson_conversations lc LEFT JOIN users u ON u.id=lc.teacher_id
WHERE u.id IS NULL
UNION ALL
SELECT 'lesson_messages.sender_id', lm.id, lm.sender_id
FROM lesson_messages lm LEFT JOIN users u ON u.id=lm.sender_id
WHERE u.id IS NULL
UNION ALL
SELECT 'student_questions.student_id', sq.id, sq.student_id
FROM student_questions sq LEFT JOIN users u ON u.id=sq.student_id
WHERE u.id IS NULL
UNION ALL
SELECT 'homework_submissions.student_id', hs.id, hs.student_id
FROM homework_submissions hs LEFT JOIN users u ON u.id=hs.student_id
WHERE u.id IS NULL
UNION ALL
SELECT 'lesson_conversations.lesson_id', lc.id, lc.lesson_id
FROM lesson_conversations lc LEFT JOIN teacher_lesson_sessions ls ON ls.id=lc.lesson_id
WHERE ls.id IS NULL
UNION ALL
SELECT 'lesson_homework.lesson_id', h.id, h.lesson_id
FROM lesson_homework h LEFT JOIN teacher_lesson_sessions ls ON ls.id=h.lesson_id
WHERE ls.id IS NULL
UNION ALL
SELECT 'homework_submissions.homework_id', hs.id, hs.homework_id
FROM homework_submissions hs LEFT JOIN lesson_homework h ON h.id=hs.homework_id
WHERE h.id IS NULL
UNION ALL
SELECT 'homework_answers.question_id', ha.id, ha.question_id
FROM homework_answers ha LEFT JOIN homework_questions hq ON hq.id=ha.question_id
WHERE hq.id IS NULL
ORDER BY relationship, record_id;

-- 7) Detect rows that would conflict with the new year-aware assignment-grade
-- unique index after the legacy rows receive their academic-year backfill.
SELECT assignment_id, grade, book_id, COALESCE(section, '') AS normalized_section,
       COUNT(*) AS duplicate_count,
       ARRAY_AGG(id ORDER BY id) AS row_ids
FROM teacher_assignment_grades
GROUP BY assignment_id, grade, book_id, COALESCE(section, '')
HAVING COUNT(*) > 1
ORDER BY duplicate_count DESC;

-- 8) Check legacy sessions whose assignment/book/grade/section mapping cannot
-- be matched to an assignment-grade row; their year will fall back to the
-- school's current academic year during backfill.
SELECT s.id AS lesson_session_id, s.assignment_id, s.book_id, s.grade, s.section,
       s.school_id, ay.academic_year AS school_current_year
FROM teacher_lesson_sessions s
LEFT JOIN teacher_assignment_grades ag
  ON ag.assignment_id=s.assignment_id
 AND ag.book_id=s.book_id
 AND ag.grade=s.grade
 AND ag.section IS NOT DISTINCT FROM s.section
LEFT JOIN school_academic_year_settings ay ON ay.school_id=s.school_id
WHERE ag.id IS NULL
ORDER BY s.created_at DESC;

-- 9) Check school settings that would be initialized from active enrollments.
-- Multiple active years for one school should be reviewed before choosing a current year.
SELECT school_id, COUNT(DISTINCT academic_year) AS active_year_count,
       ARRAY_AGG(DISTINCT academic_year ORDER BY academic_year) AS active_years
FROM enrollments
WHERE status='active'
GROUP BY school_id
HAVING COUNT(DISTINCT academic_year) > 1
ORDER BY school_id;

-- 10) Check assessment-related historical scope mismatches. These constraints
-- are added NOT VALID, so existing rows are retained, but should be reviewed.
SELECT a.id AS assessment_id, a.school_id, a.academic_year, a.assignment_id,
       a.teacher_id, ta.school_id AS assignment_school_id,
       ta.teacher_id AS assignment_teacher_id
FROM assessments a
LEFT JOIN teacher_assignments ta ON ta.id=a.assignment_id
WHERE ta.id IS NULL
   OR a.school_id IS DISTINCT FROM ta.school_id
   OR a.teacher_id IS DISTINCT FROM ta.teacher_id
ORDER BY a.created_at DESC;

ROLLBACK;
