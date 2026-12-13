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


-- 6) Identify legacy lesson sessions that do not match an existing
-- assignment-grade mapping. Their academic year will fall back to the
-- inferred current school year during the new schema backfill.
SELECT s.id AS lesson_session_id, s.assignment_id, s.book_id, s.grade, s.section,
       s.school_id, ag.id AS matching_assignment_grade_id
FROM teacher_lesson_sessions s
LEFT JOIN teacher_assignment_grades ag
  ON ag.assignment_id=s.assignment_id
 AND ag.book_id=s.book_id
 AND ag.grade=s.grade
 AND ag.section IS NOT DISTINCT FROM s.section
WHERE ag.id IS NULL
ORDER BY s.created_at DESC;

-- 7) Multiple active enrollment years in one school make the initial
-- current-year selection ambiguous and should be reviewed manually.
SELECT school_id, COUNT(DISTINCT academic_year) AS active_year_count,
       ARRAY_AGG(DISTINCT academic_year ORDER BY academic_year) AS active_years
FROM enrollments
WHERE status='active'
GROUP BY school_id
HAVING COUNT(DISTINCT academic_year) > 1
ORDER BY school_id;

ROLLBACK;
