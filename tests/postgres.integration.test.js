import test from 'node:test';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import pg from 'pg';
import jwt from 'jsonwebtoken';

const enabled = process.env.RUN_POSTGRES_INTEGRATION === '1';
test('PostgreSQL integration: schools, sections, lessons, messaging and homework stay isolated', { skip: !enabled, timeout: 30000 }, async () => {
  assert.ok(process.env.DATABASE_URL, 'DATABASE_URL is required');
  assert.ok(process.env.JWT_SECRET, 'JWT_SECRET is required');
  const pool = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  const base = process.env.TEST_BASE_URL || 'http://127.0.0.1:8000';
  const createdSchoolIds = [];
  let enrollmentFailureFunction = null;
  let enrollmentFailureTrigger = null;
  const token = (user) => jwt.sign({
    sub: user.id, role: user.role, school_id: user.school_id,
    grade: user.grade ?? null, section: user.section ?? null,
    must_change_password: false
  }, process.env.JWT_SECRET, { expiresIn: '1h', issuer: 'unified-learning-platform' });
  const request = async (path, user, method = 'GET', body) => {
    const response = await fetch(base + path, {
      method,
      headers: {
        authorization: 'Bearer ' + token(user),
        ...(body === undefined ? {} : { 'content-type': 'application/json' })
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) })
    });
    const text = await response.text();
    let data;
    try { data = text ? JSON.parse(text) : null; } catch { data = text; }
    return { status: response.status, data };
  };
  const addUser = async (schoolId, name, role, grade = null, section = null) => {
    const r = await pool.query(
      'INSERT INTO users(school_id,full_name,login_id,password_hash,role,grade,section,must_change_password) VALUES($1,$2,$3,$4,$5,$6,$7,false) RETURNING id,school_id,role,grade,section',
      [schoolId, name, name.toLowerCase().replace(/[^a-z0-9]/g, '') + '-' + randomUUID(), 'integration-test-hash', role, grade, section]
    );
    return r.rows[0];
  };
  const addSchool = async (name) => {
    const r = await pool.query('INSERT INTO schools(name) VALUES($1) RETURNING id', [name]);
    await pool.query("INSERT INTO school_academic_year_settings(school_id,academic_year) VALUES($1,'2026-2027')", [r.rows[0].id]);
    createdSchoolIds.push(r.rows[0].id);
    return r.rows[0].id;
  };
  try {
    const health = await fetch(base + '/health');
    assert.equal(health.status, 200, 'application must be ready before integration tests');

    const schoolA = await addSchool('Integration School A ' + randomUUID());
    const assessmentTables = await pool.query(
      "SELECT table_name FROM information_schema.tables WHERE table_schema='public' AND table_name = ANY($1::text[])",
      [['assessments','assessment_questions','assessment_attempts','assessment_answers','assessment_results','assessment_email_releases','assessment_email_delivery_logs']]
    );
    assert.deepEqual(
      assessmentTables.rows.map(x => x.table_name).sort(),
      ['assessment_answers','assessment_attempts','assessment_email_delivery_logs','assessment_email_releases','assessment_questions','assessment_results','assessments'].sort(),
      'assessment schema creates separate assessment, question, attempt, answer and result records'
    );
    const assessmentScopeConstraints = await pool.query(
      "SELECT conname FROM pg_constraint WHERE conname = ANY($1::text[])",
      [['fk_assessment_assignment_scope','fk_assessment_book_school','fk_assessment_attempt_scope','fk_assessment_result_scope']]
    );
    assert.equal(assessmentScopeConstraints.rowCount, 4, 'assessment records enforce school and academic-year scope');

    const enrollmentFailureSuffix = randomUUID().replaceAll('-', '');
    enrollmentFailureFunction = 'test_fail_enrollment_' + enrollmentFailureSuffix;
    enrollmentFailureTrigger = 'test_fail_enrollment_trigger_' + enrollmentFailureSuffix;
    await pool.query("CREATE FUNCTION " + enrollmentFailureFunction + "() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN IF NEW.grade = ''INTEGRATION_FAIL_ENROLLMENT'' THEN RAISE EXCEPTION ''forced enrollment failure''; END IF; RETURN NEW; END'");
    await pool.query(`CREATE TRIGGER ${enrollmentFailureTrigger} BEFORE INSERT ON enrollments FOR EACH ROW EXECUTE FUNCTION ${enrollmentFailureFunction}()`);

    const schoolB = await addSchool('Integration School B ' + randomUUID());
    const teacherA = await addUser(schoolA, 'Teacher A ' + randomUUID(), 'teacher');
    const studentA = await addUser(schoolA, 'Student A ' + randomUUID(), 'student', 'Grade 6', 'A');
    const studentB = await addUser(schoolA, 'Student B ' + randomUUID(), 'student', 'Grade 6', 'B');
    const teacherB = await addUser(schoolB, 'Teacher B ' + randomUUID(), 'teacher');
    const studentC = await addUser(schoolB, 'Student C ' + randomUUID(), 'student', 'Grade 6', 'A');

    const schoolAdminA = await addUser(schoolA, 'School Admin A ' + randomUUID(), 'school_admin');
    const platformAdmin = await addUser(null, 'Platform Admin ' + randomUUID(), 'super_admin');
    const schoolAdminB = await addUser(schoolB, 'School Admin B ' + randomUUID(), 'school_admin');
    const schoolAdminOther = await addUser(schoolA, 'School Admin Other ' + randomUUID(), 'school_admin');

    const resetTeacherPin = await request('/api/users/' + teacherA.id + '/reset-pin', schoolAdminA, 'POST');
    assert.equal(resetTeacherPin.status, 200, 'school admin can reset a teacher PIN');
    assert.ok(resetTeacherPin.data.temporary_pin);
    const resetStudentPin = await request('/api/users/' + studentA.id + '/reset-pin', schoolAdminA, 'POST');
    assert.equal(resetStudentPin.status, 200, 'school admin can reset a student PIN');
    assert.ok(resetStudentPin.data.temporary_pin);
    await pool.query('UPDATE users SET must_change_password=false WHERE id = ANY($1::uuid[])', [[teacherA.id, studentA.id]]);

    const otherAdminBefore = await pool.query('SELECT password_hash FROM users WHERE id=$1', [schoolAdminOther.id]);
    const resetOtherAdminPin = await request('/api/users/' + schoolAdminOther.id + '/reset-pin', schoolAdminA, 'POST');
    assert.equal(resetOtherAdminPin.status, 404, 'school admin cannot reset another school admin PIN');
    const otherAdminAfter = await pool.query('SELECT password_hash FROM users WHERE id=$1', [schoolAdminOther.id]);
    assert.equal(otherAdminAfter.rows[0].password_hash, otherAdminBefore.rows[0].password_hash, 'denied reset leaves the other admin credentials unchanged');

    const resetForeignTeacherPin = await request('/api/users/' + teacherB.id + '/reset-pin', schoolAdminA, 'POST');
    assert.equal(resetForeignTeacherPin.status, 404, 'school admin cannot reset a user PIN in another school');
    const newStudentLogin = 'new-student-' + randomUUID();
    const newStudent = await request('/api/users', schoolAdminA, 'POST', {
      full_name: 'Atomic Student', login_id: newStudentLogin, role: 'student',
      grade: 'Grade 7', section: 'C', academic_year: '2026-2027'
    });
    assert.equal(newStudent.status, 201, 'student account and enrollment are created together');
    const newStudentEnrollment = await pool.query(
      'SELECT school_id,grade,section,academic_year FROM enrollments WHERE student_id=$1',
      [newStudent.data.id]
    );
    assert.equal(newStudentEnrollment.rowCount, 1);
    assert.equal(newStudentEnrollment.rows[0].school_id, schoolA);
    assert.equal(newStudentEnrollment.rows[0].grade, 'Grade 7');
    assert.equal(newStudentEnrollment.rows[0].section, 'C');

    await pool.query('UPDATE users SET must_change_password=false WHERE id=$1', [newStudent.data.id]);
    const promotionRoster = await request('/api/admin/students/promotion-roster?academic_year=2026-2027', schoolAdminA);
    assert.equal(promotionRoster.status, 200, 'school admin can view the current-year promotion roster');
    assert.ok(promotionRoster.data.some(x => x.id === newStudent.data.id));
    const defaultAnnex = await request('/api/schools', platformAdmin, 'POST', {
      name: 'Default Annex ' + randomUUID(), admin_full_name: 'Annex Admin', admin_login_id: 'annex-' + randomUUID()
    });
    assert.equal(defaultAnnex.status, 201, 'schools without a developer-defined structure default to one annex unit');
    createdSchoolIds.push(defaultAnnex.data.school.id);
    assert.equal(defaultAnnex.data.school.school_type, 'annex');
    assert.deepEqual(defaultAnnex.data.academic_structure.map(s => [s.name, s.grades]), [['ملحق دراسي', ['الوحدة الدراسية']]]);
    const kindergarten = await request('/api/schools', platformAdmin, 'POST', {
      name: 'Kindergarten ' + randomUUID(), school_type: 'kindergarten',
      admin_full_name: 'Kindergarten Admin', admin_login_id: 'kindergarten-' + randomUUID()
    });
    assert.equal(kindergarten.status, 201, 'developer can choose a one-unit kindergarten structure');
    createdSchoolIds.push(kindergarten.data.school.id);
    assert.equal(kindergarten.data.school.school_type, 'kindergarten');
    assert.deepEqual(kindergarten.data.academic_structure.map(s => [s.name, s.grades]), [['روضة أطفال', ['الوحدة الدراسية']]]);
    const customCreated = await request('/api/schools', platformAdmin, 'POST', {
      name: 'Custom School ' + randomUUID(), admin_full_name: 'Custom Admin', admin_login_id: 'custom-' + randomUUID(),
      stages: [{ name: 'Primary', grades: ['Grade 1', 'Grade 2'] }]
    });
    assert.equal(customCreated.status, 201, 'developer supplies a custom academic structure for every other school');
    createdSchoolIds.push(customCreated.data.school.id);
    assert.equal(customCreated.data.school.school_type, 'custom');
    assert.deepEqual(customCreated.data.academic_structure.map(s => [s.name, s.grades]), [['Primary', ['Grade 1', 'Grade 2']]]);
    const conversionSchoolId = customCreated.data.school.id;
    const conversionAdmin = await addUser(conversionSchoolId, 'Conversion Admin ' + randomUUID(), 'school_admin');
    const conversionTeacher = await addUser(conversionSchoolId, 'Conversion Teacher ' + randomUUID(), 'teacher');
    const conversionStudent = await addUser(conversionSchoolId, 'Conversion Student ' + randomUUID(), 'student', 'Grade 1', 'A');
    const oldLevel = (await pool.query(
      "SELECT g.id,g.stage_id FROM school_grade_levels g JOIN school_academic_stages s ON s.id=g.stage_id WHERE g.school_id=$1 AND s.name='Primary' AND g.name='Grade 1'",
      [conversionSchoolId]
    )).rows[0];
    await pool.query(
      "INSERT INTO enrollments(school_id,student_id,grade,section,academic_year,status,stage_name,grade_level_id) VALUES($1,$2,'Grade 1','A','2026-2027','active','Primary',$3),($1,$2,'Grade 1','A','2025-2026','completed','Primary',$3)",
      [conversionSchoolId, conversionStudent.id, oldLevel.id]
    );
    const conversionBook = (await pool.query(
      "INSERT INTO books(school_id,title,subject,grade,grade_level_id) VALUES($1,'Conversion Book','Math','Grade 1',$2) RETURNING id",
      [conversionSchoolId, oldLevel.id]
    )).rows[0].id;
    const conversionAssignment = (await pool.query(
      "INSERT INTO teacher_assignments(school_id,teacher_id,subject,status) VALUES($1,$2,'Math','active') RETURNING id",
      [conversionSchoolId, conversionTeacher.id]
    )).rows[0].id;
    await pool.query(
      "INSERT INTO teacher_assignment_grades(assignment_id,grade,section,book_id,status,academic_year,grade_level_id) VALUES($1,'Grade 1','A',$2,'active','2026-2027',$3)",
      [conversionAssignment, conversionBook, oldLevel.id]
    );
    const conversionLesson = (await pool.query(
      "INSERT INTO teacher_lesson_sessions(school_id,teacher_id,assignment_id,grade,section,book_id,title,lesson_title,status,academic_year,grade_level_id) VALUES($1,$2,$3,'Grade 1','A',$4,'Lesson','Old grade lesson','published','2026-2027',$5) RETURNING id",
      [conversionSchoolId, conversionTeacher.id, conversionAssignment, conversionBook, oldLevel.id]
    )).rows[0].id;
    const conversionAssessment = (await pool.query(
      "INSERT INTO assessments(school_id,academic_year,teacher_id,assignment_id,book_id,grade,section,assessment_type,title,grade_level_id) VALUES($1,'2026-2027',$2,$3,$4,'Grade 1','A','monthly','Historical identity',$5) RETURNING id",
      [conversionSchoolId, conversionTeacher.id, conversionAssignment, conversionBook, oldLevel.id]
    )).rows[0].id;
    const deniedConversionPreview = await request('/api/schools/' + conversionSchoolId + '/conversion-preview', conversionAdmin, 'POST', { target_type: 'annex' });
    assert.equal(deniedConversionPreview.status, 403, 'school admin cannot preview or convert school structure');
    const conversionPreview = await request('/api/schools/' + conversionSchoolId + '/conversion-preview', platformAdmin, 'POST', { target_type: 'annex' });
    assert.equal(conversionPreview.status, 200, 'platform developer can preview conversion');
    assert.equal(conversionPreview.data.can_convert, true);
    assert.deepEqual(conversionPreview.data.counts, {
      active_stages: 1, active_grades: 2, active_enrollments: 1, active_assignment_mappings: 1,
      books: 1, current_year_lessons: 1, unmatched_current_year_lessons: 0
    });
    const converted = await request('/api/schools/' + conversionSchoolId + '/convert', platformAdmin, 'POST', {
      target_type: 'annex', expected_preview: conversionPreview.data
    });
    assert.equal(converted.status, 200, 'developer confirmation converts the custom school');
    assert.equal(converted.data.school_type, 'annex');
    const convertedStructure = await pool.query(
      "SELECT s.id AS stage_id,s.name AS stage_name,s.is_active AS stage_active,g.id AS grade_id,g.name AS grade_name,g.is_active AS grade_active FROM school_academic_stages s JOIN school_grade_levels g ON g.stage_id=s.id WHERE s.school_id=$1 ORDER BY s.name",
      [conversionSchoolId]
    );
    const newUnit = convertedStructure.rows.find(x => x.stage_name === 'ملحق دراسي' && x.grade_name === 'الوحدة الدراسية');
    assert.ok(newUnit && newUnit.stage_active && newUnit.grade_active, 'target one-unit structure is active');
    const oldStructure = await pool.query(
      "SELECT s.is_active AS stage_active,g.is_active AS grade_active FROM school_academic_stages s JOIN school_grade_levels g ON g.stage_id=s.id WHERE s.school_id=$1 AND s.name='Primary' AND g.name='Grade 1'",
      [conversionSchoolId]
    );
    assert.equal(oldStructure.rows[0].stage_active, false, 'old stage is deactivated, not deleted');
    assert.equal(oldStructure.rows[0].grade_active, false, 'old grade is deactivated, not deleted');
    const convertedEnrollments = await pool.query(
      'SELECT academic_year,grade,stage_name,grade_level_id,status FROM enrollments WHERE school_id=$1 AND student_id=$2 ORDER BY academic_year',
      [conversionSchoolId, conversionStudent.id]
    );
    assert.equal(convertedEnrollments.rows.find(x => x.academic_year === '2026-2027').grade, 'الوحدة الدراسية');
    assert.equal(convertedEnrollments.rows.find(x => x.academic_year === '2026-2027').grade_level_id, newUnit.grade_id);
    assert.equal(convertedEnrollments.rows.find(x => x.academic_year === '2025-2026').grade, 'Grade 1',
      'prior-year enrollment remains unchanged');
    const convertedUser = await pool.query('SELECT grade FROM users WHERE id=$1', [conversionStudent.id]);
    assert.equal(convertedUser.rows[0].grade, 'الوحدة الدراسية');
    const convertedMapping = await pool.query(
      'SELECT grade,grade_level_id FROM teacher_assignment_grades WHERE assignment_id=$1 AND academic_year=$2',
      [conversionAssignment, '2026-2027']
    );
    assert.equal(convertedMapping.rows[0].grade, 'الوحدة الدراسية');
    assert.equal(convertedMapping.rows[0].grade_level_id, newUnit.grade_id);
    const convertedBook = await pool.query('SELECT grade,grade_level_id FROM books WHERE id=$1', [conversionBook]);
    assert.equal(convertedBook.rows[0].grade, 'الوحدة الدراسية');
    assert.equal(convertedBook.rows[0].grade_level_id, newUnit.grade_id);
    const convertedSession = await pool.query('SELECT grade,grade_level_id FROM teacher_lesson_sessions WHERE id=$1', [conversionLesson]);
    assert.equal(convertedSession.rows[0].grade, 'الوحدة الدراسية');
    assert.equal(convertedSession.rows[0].grade_level_id, newUnit.grade_id);
    const retainedAssessment = await pool.query('SELECT grade,grade_level_id FROM assessments WHERE id=$1', [conversionAssessment]);
    assert.equal(retainedAssessment.rows[0].grade, 'Grade 1', 'assessment snapshot is not rewritten');
    assert.equal(retainedAssessment.rows[0].grade_level_id, oldLevel.id, 'historical assessment retains original grade identity');

    const explicitAnnex = await request('/api/schools', platformAdmin, 'POST', {
      name: 'Explicit Annex ' + randomUUID(), school_type: 'annex',
      admin_full_name: 'Explicit Annex Admin', admin_login_id: 'explicit-annex-' + randomUUID()
    });
    assert.equal(explicitAnnex.status, 201, 'developer may explicitly select the annex default');
    createdSchoolIds.push(explicitAnnex.data.school.id);
    const deniedStructureEdit = await request('/api/admin/academic-structure', schoolAdminA, 'PUT', {
      school_id: schoolA,
      stages: [{ name: 'Unauthorized', grades: ['Grade 1'] }]
    });
    assert.equal(deniedStructureEdit.status, 403, 'school admin cannot create or modify academic stages');
    const savedStructure = await request('/api/admin/academic-structure', platformAdmin, 'PUT', { school_id: schoolA, stages: [
      { name: 'Basic', grades: ['الأول', 'الثاني', 'الثالث', 'الرابع', 'الخامس', 'السادس'] },
      { name: 'Preparatory', grades: ['الأول', 'الثاني', 'الثالث'] },
      { name: 'Secondary', grades: ['الأول', 'الثاني', 'الثالث'] }
    ] });
    assert.equal(savedStructure.status, 200, 'school admin can reuse grade labels across different stages');
    assert.deepEqual(savedStructure.data.stages.map(s => [s.name, s.grades.map(g => g.name)]), [
      ['Basic', ['الأول', 'الثاني', 'الثالث', 'الرابع', 'الخامس', 'السادس']],
      ['Preparatory', ['الأول', 'الثاني', 'الثالث']],
      ['Secondary', ['الأول', 'الثاني', 'الثالث']]
    ]);
    const basicFirst = savedStructure.data.stages.find(s => s.name === 'Basic').grades[0];
    const preparatoryFirst = savedStructure.data.stages.find(s => s.name === 'Preparatory').grades[0];
    const secondaryFirst = savedStructure.data.stages.find(s => s.name === 'Secondary').grades[0];
    const ambiguousStageStudent = await request('/api/users', schoolAdminA, 'POST', {
      full_name: 'Ambiguous Grade Student', login_id: 'ambiguous-' + randomUUID(),
      role: 'student', grade: basicFirst.name, section: 'T'
    });
    assert.equal(ambiguousStageStudent.status, 400, 'student creation requires stage identity when a grade label repeats');
    assert.equal(ambiguousStageStudent.data.error, 'grade_level_required_for_repeated_grade_name');
    const explicitStageStudent = await request('/api/users', schoolAdminA, 'POST', {
      full_name: 'Explicit Stage Student', login_id: 'explicit-stage-' + randomUUID(),
      role: 'student', grade: basicFirst.name, grade_level_id: basicFirst.id, section: 'T'
    });
    assert.equal(explicitStageStudent.status, 201, 'student creation accepts an explicit grade-level ID');
    const explicitStageEnrollment = await pool.query(
      'SELECT grade_level_id,stage_name FROM enrollments WHERE student_id=$1',
      [explicitStageStudent.data.id]
    );
    assert.deepEqual([explicitStageEnrollment.rows[0].grade_level_id, explicitStageEnrollment.rows[0].stage_name], [basicFirst.id, 'Basic']);
    await pool.query("UPDATE enrollments SET status='completed' WHERE student_id=$1", [explicitStageStudent.data.id]);

    const stageBoo