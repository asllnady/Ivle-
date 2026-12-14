-- Dedicated, repeat-safe migration for immutable published-assessment audiences.
-- Prerequisites (school/year assessment scope and grade identity columns) are checked
-- by src/assessment-audience-migration.js before this SQL is executed.

ALTER TABLE assessments
 ADD COLUMN IF NOT EXISTS audience_locked_at timestamptz;

CREATE TABLE IF NOT EXISTS assessment_audience (
 assessment_id uuid NOT NULL,
 school_id uuid NOT NULL REFERENCES schools(id) ON DELETE CASCADE,
 academic_year text NOT NULL,
 student_id uuid NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
 grade_snapshot text NOT NULL,
 grade_level_id_snapshot uuid,
 section_snapshot text,
 stage_name_snapshot text,
 enrollment_status_snapshot text NOT NULL,
 included_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY(assessment_id,student_id),
 FOREIGN KEY(assessment_id,school_id,academic_year)
  REFERENCES assessments(id,school_id,academic_year) ON DELETE RESTRICT
);

CREATE INDEX IF NOT EXISTS idx_assessment_audience_student_year
 ON assessment_audience(school_id,student_id,academic_year);

-- Snapshot students currently enrolled in the exact assessment class.
INSERT INTO assessment_audience(
 assessment_id,school_id,academic_year,student_id,grade_snapshot,
 grade_level_id_snapshot,section_snapshot,stage_name_snapshot,enrollment_status_snapshot
)
SELECT a.id,a.school_id,a.academic_year,en.student_id,en.grade,en.grade_level_id,
 en.section,en.stage_name,en.status
FROM assessments a
JOIN enrollments en ON en.school_id=a.school_id AND en.academic_year=a.academic_year
 AND en.grade=a.grade AND (a.grade_level_id IS NULL OR en.grade_level_id=a.grade_level_id)
 AND en.section IS NOT DISTINCT FROM a.section AND en.status IN ('active','completed')
JOIN users u ON u.id=en.student_id AND u.school_id=en.school_id AND u.role='student'
WHERE a.status IN ('published','closed','archived')
ON CONFLICT(assessment_id,student_id) DO NOTHING;

-- Preserve former students represented by historical results, even if their
-- current enrollment has changed or no longer exists.
INSERT INTO assessment_audience(
 assessment_id,school_id,academic_year,student_id,grade_snapshot,
 grade_level_id_snapshot,section_snapshot,stage_name_snapshot,enrollment_status_snapshot
)
SELECT a.id,a.school_id,a.academic_year,z.student_id,a.grade,a.grade_level_id,a.section,
 COALESCE(en.stage_name,''),COALESCE(en.status,'completed')
FROM assessments a
JOIN assessment_results z ON z.assessment_id=a.id AND z.school_id=a.school_id AND z.academic_year=a.academic_year
LEFT JOIN enrollments en ON en.school_id=a.school_id AND en.student_id=z.student_id AND en.academic_year=a.academic_year
JOIN users u ON u.id=z.student_id AND u.school_id=a.school_id AND u.role='student'
WHERE a.status IN ('published','closed','archived')
ON CONFLICT(assessment_id,student_id) DO NOTHING;

-- Preserve former students represented only by historical attempts.
INSERT INTO assessment_audience(
 assessment_id,school_id,academic_year,student_id,grade_snapshot,
 grade_level_id_snapshot,section_snapshot,stage_name_snapshot,enrollment_status_snapshot
)
SELECT a.id,a.school_id,a.academic_year,t.student_id,a.grade,a.grade_level_id,a.section,
 COALESCE(en.stage_name,''),COALESCE(en.status,'completed')
FROM assessments a
JOIN assessment_attempts t ON t.assessment_id=a.id AND t.school_id=a.school_id AND t.academic_year=a.academic_year
LEFT JOIN enrollments en ON en.school_id=a.school_id AND en.student_id=t.student_id AND en.academic_year=a.academic_year
JOIN users u ON u.id=t.student_id AND u.school_id=a.school_id AND u.role='student'
WHERE a.status IN ('published','closed','archived')
ON CONFLICT(assessment_id,student_id) DO NOTHING;

UPDATE assessments
SET audience_locked_at=COALESCE(audience_locked_at,created_at)
WHERE status IN ('published','closed','archived');

CREATE OR REPLACE FUNCTION snapshot_assessment_audience()
RETURNS trigger LANGUAGE plpgsql AS $assessment_audience$
DECLARE locked_at timestamptz;
BEGIN
 IF NEW.status NOT IN ('published','closed','archived') THEN RETURN NEW; END IF;
 UPDATE assessments SET audience_locked_at=now()
  WHERE id=NEW.id AND audience_locked_at IS NULL
  RETURNING audience_locked_at INTO locked_at;
 IF locked_at IS NULL THEN RETURN NEW; END IF;
 INSERT INTO assessment_audience(
  assessment_id,school_id,academic_year,student_id,grade_snapshot,
  grade_level_id_snapshot,section_snapshot,stage_name_snapshot,enrollment_status_snapshot
 )
 SELECT NEW.id,NEW.school_id,NEW.academic_year,en.student_id,en.grade,en.grade_level_id,
  en.section,en.stage_name,en.status
 FROM enrollments en
 JOIN users u ON u.id=en.student_id AND u.school_id=en.school_id AND u.role='student'
 WHERE en.school_id=NEW.school_id AND en.academic_year=NEW.academic_year
  AND en.grade=NEW.grade AND (NEW.grade_level_id IS NULL OR en.grade_level_id=NEW.grade_level_id)
  AND en.section IS NOT DISTINCT FROM NEW.section AND en.status IN ('active','completed')
 ON CONFLICT(assessment_id,student_id) DO NOTHING;
 RETURN NEW;
END
$assessment_audience$;

DROP TRIGGER IF EXISTS trg_snapshot_assessment_audience ON assessments;
CREATE TRIGGER trg_snapshot_assessment_audience
 AFTER INSERT OR UPDATE ON assessments
 FOR EACH ROW EXECUTE FUNCTION snapshot_assessment_audience();

INSERT INTO app_migrations(name)
VALUES('2026-12-assessment-audience-snapshot')
ON CONFLICT(name) DO NOTHING;
