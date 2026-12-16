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
  const addSchool = async (name, schoolType = 'custom') => {
    const r = await pool.query('INSERT INTO schools(name,school_type) VALUES($1,$2) RETURNING id', [name, schoolType]);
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
      [['assessments','assessment_questions','assessment_attempts','assessment_answers','assessment_results','assessment_email_releases','assessment_email_delivery_logs','assessment_audience']]
    );
    assert.deepEqual(
      assessmentTables.rows.map(x => x.table_name).sort(),
      ['assessment_answers','assessment_attempts','assessment_audience','assessment_email_delivery_logs','assessment_email_releases','assessment_questions','assessment_results','assessments'].sort(),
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
    const annexStructureEdit = await request('/api/admin/academic-structure', platformAdmin, 'PUT', {
      school_id: defaultAnnex.data.school.id,
      stages: [{ name: 'مرحلة مضافة', grades: ['صف مضاف'] }]
    });
    assert.equal(annexStructureEdit.status, 409, 'annex academic structure cannot be changed through the API');
    assert.equal(annexStructureEdit.data.error, 'annex_structure_locked');
    const unchangedAnnexStructure = await request('/api/super-admin/schools/' + defaultAnnex.data.school.id + '/academic-structure', platformAdmin);
    assert.equal(unchangedAnnexStructure.status, 200);
    assert.deepEqual(unchangedAnnexStructure.data.stages.map(s => [s.name, s.grades.map(g => g.name)]), [['ملحق دراسي', ['الوحدة الدراسية']]]);
    const kindergarten = await request('/api/schools', platformAdmin, 'POST', {
      name: 'Kindergarten ' + randomUUID(), school_type: 'kindergarten',
      admin_full_name: 'Kindergarten Admin', admin_login_id: 'kindergarten-' + randomUUID()
    });
    assert.equal(kindergarten.status, 201, 'developer can choose a one-unit kindergarten structure');
    createdSchoolIds.push(kindergarten.data.school.id);
    assert.equal(kindergarten.data.school.school_type, 'kindergarten');
    assert.deepEqual(kindergarten.data.academic_structure.map(s => [s.name, s.grades]), [['روضة أطفال', ['الوحدة الدراسية']]]);
    const configuredKindergarten = await request('/api/schools', platformAdmin, 'POST', {
      name: 'Configured Kindergarten ' + randomUUID(), school_type: 'kindergarten',
      admin_full_name: 'Configured Kindergarten Admin', admin_login_id: 'kindergarten-levels-' + randomUUID(),
      stages: [{ name: 'المستوى الأول', grades: ['المجموعة أ', 'المجموعة ب'] }, { name: 'المستوى الثاني', grades: ['المجموعة ج'] }]
    });
    assert.equal(configuredKindergarten.status, 201, 'developer can configure kindergarten levels and groups');
    createdSchoolIds.push(configuredKindergarten.data.school.id);
    assert.equal(configuredKindergarten.data.school.school_type, 'kindergarten');
    assert.deepEqual(configuredKindergarten.data.academic_structure.map(s => [s.name, s.grades]), [
      ['المستوى الأول', ['المجموعة أ', 'المجموعة ب']], ['المستوى الثاني', ['المجموعة ج']]
    ]);
    const existingKindergartenStructure = await request('/api/super-admin/schools/' + configuredKindergarten.data.school.id + '/academic-structure', platformAdmin);
    assert.equal(existingKindergartenStructure.status, 200, 'super admin can load an existing school structure for editing');
    assert.equal(existingKindergartenStructure.data.school_type, 'kindergarten');
    assert.deepEqual(existingKindergartenStructure.data.stages.map(s => [s.name, s.grades.map(g => g.name)]), [
      ['المستوى الأول', ['المجموعة أ', 'المجموعة ب']], ['المستوى الثاني', ['المجموعة ج']]
    ]);
    const updateKindergartenStructure = await request('/api/admin/academic-structure', platformAdmin, 'PUT', {
      school_id: configuredKindergarten.data.school.id,
      stages: [{ name: 'المستوى التمهيدي', grades: ['المجموعة الجديدة'] }, { name: 'المستوى المتقدم', grades: ['مجموعة المتقدم'] }]
    });
    assert.equal(updateKindergartenStructure.status, 200, 'super admin can update an existing kindergarten structure');
    assert.deepEqual(updateKindergartenStructure.data.stages.map(s => [s.name, s.grades.map(g => g.name)]), [
      ['المستوى التمهيدي', ['المجموعة الجديدة']], ['المستوى المتقدم', ['مجموعة المتقدم']]
    ]);
    const updatedKindergartenStructure = await request('/api/super-admin/schools/' + configuredKindergarten.data.school.id + '/academic-structure', platformAdmin);
    assert.equal(updatedKindergartenStructure.data.school_type, 'kindergarten', 'editing preserves kindergarten school type');
    assert.deepEqual(updatedKindergartenStructure.data.stages.map(s => [s.name, s.grades.map(g => g.name)]), [
      ['المستوى التمهيدي', ['المجموعة الجديدة']], ['المستوى المتقدم', ['مجموعة المتقدم']]
    ]);
    const retiredKindergartenRows = await pool.query(
      "SELECT (SELECT COUNT(*)::int FROM school_academic_stages WHERE school_id=$1 AND name IN ('المستوى الأول','المستوى الثاني') AND is_active=false) AS stages, (SELECT COUNT(*)::int FROM school_grade_levels WHERE school_id=$1 AND name IN ('المجموعة أ','المجموعة ب','المجموعة ج') AND is_active=false) AS groups",
      [configuredKindergarten.data.school.id]
    );
    assert.deepEqual(retiredKindergartenRows.rows[0], { stages: 2, groups: 3 }, 'replaced kindergarten levels and groups are deactivated, not deleted');
    const customCreated = await request('/api/schools', platformAdmin, 'POST', {
      name: 'Custom School ' + randomUUID(), admin_full_name: 'Custom Admin', admin_login_id: 'custom-' + randomUUID(),
      stages: [{ name: 'Primary', grades: ['Grade 1', 'Grade 2'] }]
    });
    assert.equal(customCreated.status, 201, 'developer supplies a custom academic structure for every other school');
    createdSchoolIds.push(customCreated.data.school.id);
    assert.equal(customCreated.data.school.school_type, 'custom');
    assert.deepEqual(customCreated.data.academic_structure.map(s => [s.name, s.grades]), [['Primary', ['Grade 1', 'Grade 2']]]);
    const updateCustomStructure = await request('/api/admin/academic-structure', platformAdmin, 'PUT', {
      school_id: customCreated.data.school.id,
      stages: [{ name: 'Preparatory', grades: ['Grade 7', 'Grade 8'] }, { name: 'Secondary', grades: ['Grade 10'] }]
    });
    assert.equal(updateCustomStructure.status, 200, 'super admin can update an existing custom school structure');
    assert.deepEqual(updateCustomStructure.data.stages.map(s => [s.name, s.grades.map(g => g.name)]), [
      ['Preparatory', ['Grade 7', 'Grade 8']], ['Secondary', ['Grade 10']]
    ]);
    const updatedCustomStructure = await request('/api/super-admin/schools/' + customCreated.data.school.id + '/academic-structure', platformAdmin);
    assert.equal(updatedCustomStructure.data.school_type, 'custom', 'editing preserves custom school type');
    assert.deepEqual(updatedCustomStructure.data.stages.map(s => [s.name, s.grades.map(g => g.name)]), [
      ['Preparatory', ['Grade 7', 'Grade 8']], ['Secondary', ['Grade 10']]
    ]);
    const retiredCustomRows = await pool.query(
      "SELECT (SELECT COUNT(*)::int FROM school_academic_stages WHERE school_id=$1 AND name='Primary' AND is_active=false) AS stages, (SELECT COUNT(*)::int FROM school_grade_levels WHERE school_id=$1 AND name IN ('Grade 1','Grade 2') AND is_active=false) AS grades",
      [customCreated.data.school.id]
    );
    assert.deepEqual(retiredCustomRows.rows[0], { stages: 1, grades: 2 }, 'replaced custom stages and grades are deactivated, not deleted');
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
      active_stages: 2, active_grades: 3, active_enrollments: 1, active_assignment_mappings: 1,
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

    const stageBook = async (subject, level, title) => (await pool.query(
      'INSERT INTO books(school_id,title,subject,grade,grade_level_id,created_by) VALUES($1,$2,$3,$4,$5,$6) RETURNING id',
      [schoolA, title + ' ' + randomUUID(), subject, level.name, level.id, schoolAdminA.id]
    )).rows[0].id;
    const basicMathBook = await stageBook('Stage Scoped Mathematics', basicFirst, 'Basic Math');
    const prepMathBook = await stageBook('Stage Scoped Mathematics', preparatoryFirst, 'Preparatory Math');
    const secondaryMathBook = await stageBook('Stage Scoped Mathematics', secondaryFirst, 'Secondary Math');
    const basicScienceBook = await stageBook('Stage Scoped Science', basicFirst, 'Basic Science');
    const batchAssignment = await request('/api/teacher/assignments', schoolAdminA, 'POST', {
      teacher_id: teacherA.id,
      assignments: [
        { subject: 'Stage Scoped Mathematics', grades: [
          { grade: basicFirst.name, grade_level_id: basicFirst.id, book_id: basicMathBook, section: 'A' },
          { grade: preparatoryFirst.name, grade_level_id: preparatoryFirst.id, book_id: prepMathBook, section: 'A' },
          { grade: secondaryFirst.name, grade_level_id: secondaryFirst.id, book_id: secondaryMathBook, section: 'A' }
        ] },
        { subject: 'Stage Scoped Science', grades: [
          { grade: basicFirst.name, grade_level_id: basicFirst.id, book_id: basicScienceBook, section: 'A' }
        ] }
      ]
    });
    assert.equal(batchAssignment.status, 201, 'one request assigns multiple subjects and multiple stages to one teacher');
    assert.equal(batchAssignment.data.assignments.length, 2);
    const stageAssignments = await request('/api/admin/assignments', schoolAdminA);
    const mathStageRows = stageAssignments.data.filter(x => x.teacher_id === teacherA.id && x.subject === 'Stage Scoped Mathematics' && x.grade_link_id);
    assert.deepEqual(mathStageRows.map(x => x.stage_name).sort(), ['Basic', 'Preparatory', 'Secondary'],
      'identically named grades remain separate across all configured stages');
    assert.equal(new Set(mathStageRows.map(x => x.grade_level_id)).size, 3);

    const partTerms = (await pool.query(
      "INSERT INTO school_academic_terms(school_id,academic_year,name,term_order,status) VALUES($1,'2026-2027','First Term',1,'open'),($1,'2026-2027','Second Term',2,'open') RETURNING id,name,term_order",
      [schoolA]
    )).rows;
    const partOneBook = (await pool.query(
      "INSERT INTO books(school_id,title,subject,grade,grade_level_id,part_label,part_order,created_by) VALUES($1,'Term-linked Mathematics','Term-linked Mathematics',$2,$3,'الجزء الأول',1,$4) RETURNING id",
      [schoolA,basicFirst.name,basicFirst.id,schoolAdminA.id]
    )).rows[0].id;
    const partTwoBook = (await pool.query(
      "INSERT INTO books(school_id,title,subject,grade,grade_level_id,part_label,part_order,created_by) VALUES($1,'Term-linked Mathematics','Term-linked Mathematics',$2,$3,'الجزء الثاني',2,$4) RETURNING id",
      [schoolA,basicFirst.name,basicFirst.id,schoolAdminA.id]
    )).rows[0].id;
    const termPartAssignment = await request('/api/teacher/assignments', schoolAdminA, 'POST', {
      teacher_id: teacherA.id,
      assignments: [{ subject: 'Term-linked Mathematics', grades: [
        { grade: basicFirst.name, grade_level_id: basicFirst.id, book_id: partOneBook, section: 'B', academic_term_id: partTerms[0].id },
        { grade: basicFirst.name, grade_level_id: basicFirst.id, book_id: partTwoBook, section: 'B', academic_term_id: partTerms[1].id }
      ] }]
    });
    assert.equal(termPartAssignment.status, 201, 'book parts can be assigned to their corresponding open academic terms');
    const termPartRows = (await request('/api/admin/assignments', schoolAdminA)).data
      .filter(x => x.teacher_id === teacherA.id && x.subject === 'Term-linked Mathematics' && x.grade_link_id);
    assert.deepEqual(termPartRows.map(x => [x.academic_term_name,x.part_label,x.part_order]).sort((x,y)=>x[2]-y[2]), [
      ['First Term','الجزء الأول',1],['Second Term','الجزء الثاني',2]
    ], 'assignment records retain the book part and academic term association');

    const closedTerm = (await pool.query(
      "INSERT INTO school_academic_terms(school_id,academic_year,name,term_order,status,closed_at) VALUES($1,'2026-2027','Closed Term',3,'closed',now()) RETURNING id",
      [schoolA]
    )).rows[0].id;
    const closedTermAssignment = await request('/api/teacher/assignments', schoolAdminA, 'POST', {
      teacher_id: teacherA.id,
      assignments: [{ subject: 'Term-linked Mathematics', grades: [
        { grade: basicFirst.name, grade_level_id: basicFirst.id, book_id: partOneBook, section: 'C', academic_term_id: closedTerm }
      ] }]
    });
    assert.equal(closedTermAssignment.status, 400, 'closed academic terms cannot receive new curriculum assignments');
    const duplicateStageAssignment = await request('/api/teacher/assignments', schoolAdminA, 'POST', {
      teacher_id: teacherA.id,
      assignments: [{ subject: 'Stage Scoped Mathematics', grades: [
        { grade: basicFirst.name, grade_level_id: basicFirst.id, book_id: basicMathBook, section: 'A' },
        { grade: basicFirst.name, grade_level_id: basicFirst.id, book_id: basicMathBook, section: 'A' }
      ] }]
    });
    assert.equal(duplicateStageAssignment.status, 400, 'duplicate stage/grade/book/section entries in one batch are rejected');
    const secondTeacher = await addUser(schoolA, 'Second Stage Teacher ' + randomUUID(), 'teacher');
    const sameSubjectOtherTeacher = await request('/api/teacher/assignments', schoolAdminA, 'POST', {
      teacher_id: secondTeacher.id,
      assignments: [{ subject: 'Stage Scoped Mathematics', grades: [
        { grade: basicFirst.name, grade_level_id: basicFirst.id, book_id: basicMathBook, section: 'A' }
      ] }]
    });
    assert.equal(sameSubjectOtherTeacher.status, 201, 'the same subject and class may be assigned to another teacher');

    const duplicateWithinStage = await request('/api/admin/academic-structure', platformAdmin, 'PUT', { school_id: schoolA, stages: [
      { name: 'Basic', grades: ['الأول', 'الأول'] }
    ] });
    assert.equal(duplicateWithinStage.status, 400, 'duplicate grade labels within the same stage are rejected');
    assert.equal(duplicateWithinStage.data.error, 'invalid_or_duplicate_grade');
    const restoredPromotionStructure = await request('/api/admin/academic-structure', platformAdmin, 'PUT', { school_id: schoolA, stages: [
      { name: 'Primary', grades: ['Grade 7'] },
      { name: 'Middle', grades: ['Grade 8', 'Grade 9'] }
    ] });
    assert.equal(restoredPromotionStructure.status, 200, 'restore the promotion fixture grades after testing repeated labels');
    const foreignStructure = await request('/api/admin/academic-structure', schoolAdminB);
    assert.equal(foreignStructure.status, 200);
    assert.deepEqual(foreignStructure.data.stages, [], 'each school has an independent academic structure');
    const teacherStructure = await request('/api/admin/academic-structure', teacherA, 'PUT', { stages: [{ name: 'Not Allowed', grades: ['Grade 1'] }] });
    assert.equal(teacherStructure.status, 403, 'teachers cannot change school academic structure');
    const foreignPromotionStudent = await addUser(schoolB, 'Foreign Promotion Student ' + randomUUID(), 'student', 'Grade 9', 'Z');
    await pool.query(
      'INSERT INTO enrollments(school_id,student_id,grade,section,academic_year,status) VALUES($1,$2,$3,$4,$5,$6)',
      [schoolB, foreignPromotionStudent.id, 'Grade 9', 'Z', '2026-2027', 'active']
    );
    const currentYearSetting = await request('/api/admin/academic-year', schoolAdminA);
    assert.equal(currentYearSetting.status, 200);
    assert.equal(currentYearSetting.data.academic_year, '2026-2027');
    const repeatStudent = await request('/api/users', schoolAdminA, 'POST', {
      full_name: 'Repeating Student ' + randomUUID(), login_id: 'repeat-' + randomUUID(),
      role: 'student', grade: 'Grade 7', section: 'C'
    });
    assert.equal(repeatStudent.status, 201);
    await pool.query('UPDATE users SET is_active=false WHERE id=$1', [repeatStudent.data.id]);
    const rosterWithInactive = await request('/api/admin/students/promotion-roster?academic_year=2026-2027', schoolAdminA);
    const inactiveRosterEntry = rosterWithInactive.data.find(x => x.id === repeatStudent.data.id);
    assert.ok(inactiveRosterEntry, 'promotion roster includes students with inactive accounts but active enrollments');
    assert.equal(inactiveRosterEntry.is_active, false, 'promotion roster exposes account status for the administrator');
    const partialPromotion = await request('/api/admin/students/promote', schoolAdminA, 'POST', {
      from_academic_year: '2026-2027', to_academic_year: '2027-2028',
      decisions: [{ student_id: newStudent.data.id, grade: 'Grade 8', section: 'D' }]
    });
    assert.equal(partialPromotion.status, 409, 'school year transition rejects a partial student roster');
    assert.equal(partialPromotion.data.error, 'all_students_must_be_processed');
    const rolledBackPartial = await pool.query("SELECT academic_year,status FROM enrollments WHERE student_id=$1 ORDER BY academic_year", [newStudent.data.id]);
    assert.deepEqual(rolledBackPartial.rows.map(x => [x.academic_year,x.status]), [['2026-2027','active']],
      'a rejected partial transition rolls back all enrollment changes');
    const promotion = await request('/api/admin/students/promote', schoolAdminA, 'POST', {
      from_academic_year: '2026-2027', to_academic_year: '2027-2028',
      decisions: [
        { student_id: newStudent.data.id, grade: 'Grade 8', section: 'D' },
        { student_id: repeatStudent.data.id, grade: 'Grade 7', section: 'C' }
      ]
    });
    assert.equal(promotion.status, 200, 'school admin can transition the complete student roster into the next academic year');
    assert.equal(promotion.data.promoted_count, 2);
    assert.equal(promotion.data.current_academic_year, '2027-2028', 'school year advances after every active enrollment receives a new-year enrollment, including inactive accounts');
    const repeatEnrollment = await pool.query("SELECT grade,academic_year,status FROM enrollments WHERE student_id=$1 ORDER BY academic_year", [repeatStudent.data.id]);
    assert.deepEqual(repeatEnrollment.rows.map(x => [x.grade,x.academic_year,x.status]), [
      ['Grade 7','2026-2027','completed'], ['Grade 7','2027-2028','active']
    ], 'a student who repeats a grade still receives a new enrollment for the next academic year');
    const autoYearStudent = await request('/api/users', schoolAdminA, 'POST', {
      full_name: 'Current Year Student', login_id: 'current-year-' + randomUUID(),
      role: 'student', grade: 'Grade 8', section: 'E'
    });
    assert.equal(autoYearStudent.status, 201);
    const autoYearEnrollment = await pool.query('SELECT academic_year,stage_name FROM enrollments WHERE student_id=$1', [autoYearStudent.data.id]);
    assert.deepEqual([autoYearEnrollment.rows[0].academic_year,autoYearEnrollment.rows[0].stage_name], ['2027-2028','Middle'],
      'new student accounts inherit the school current year and stage');
    const prematureYearChange = await request('/api/admin/academic-year', schoolAdminA, 'PUT', { academic_year: '2028-2029' });
    assert.equal(prematureYearChange.status, 409, 'school year cannot advance while active students remain in the current year');
    const promotionHistory = await pool.query(
      'SELECT grade,section,academic_year,status FROM enrollments WHERE student_id=$1 ORDER BY academic_year',
      [newStudent.data.id]
    );
    assert.deepEqual(promotionHistory.rows.map(x => [x.grade,x.section,x.academic_year,x.status]), [
      ['Grade 7','C','2026-2027','completed'], ['Grade 8','D','2027-2028','active']
    ], 'promotion preserves the previous enrollment and creates a new active enrollment');
    const adminHistory = await request('/api/admin/students/' + newStudent.data.id + '/academic-history', schoolAdminA);
    assert.equal(adminHistory.status, 200, 'school admin can view a student academic history in their own school');
    assert.deepEqual(adminHistory.data.history.map(x => [x.grade,x.section,x.academic_year,x.status,x.stage_name]), [
      ['Grade 8','D','2027-2028','active','Middle'], ['Grade 7','C','2026-2027','completed',null]
    ], 'academic history keeps the stage snapshot for new enrollments and does not guess older stage data');
    const studentHistory = await request('/api/student/academic-history', newStudent.data);
    assert.equal(studentHistory.status, 200, 'student can view their own academic history');
    assert.equal(studentHistory.data.history.length, 2);
    const foreignHistory = await request('/api/admin/students/' + newStudent.data.id + '/academic-history', schoolAdminB);
    assert.equal(foreignHistory.status, 404, 'another school cannot read this student academic history');
    const promotedUser = await pool.query('SELECT grade,section FROM users WHERE id=$1', [newStudent.data.id]);
    assert.equal(promotedUser.rows[0].grade, 'Grade 8');
    assert.equal(promotedUser.rows[0].section, 'D');
    const promotedMe = await request('/api/me', newStudent.data);
    assert.equal(promotedMe.status, 200);
    assert.equal(promotedMe.data.grade, 'Grade 8', 'existing student sessions receive the newly approved grade');
    assert.equal(promotedMe.data.section, 'D', 'existing student sessions receive the newly approved section');
    const duplicatePromotion = await request('/api/admin/students/promote', schoolAdminA, 'POST', {
      from_academic_year: '2026-2027', to_academic_year: '2027-2028',
      decisions: [{ student_id: newStudent.data.id, grade: 'Grade 8', section: 'D' }]
    });
    assert.equal(duplicatePromotion.status, 409, 'a promotion cannot be run from a year that is no longer the school current year');
    const foreignPromotion = await request('/api/admin/students/promote', schoolAdminA, 'POST', {
      from_academic_year: '2027-2028', to_academic_year: '2028-2029',
      decisions: [{ student_id: foreignPromotionStudent.id, grade: 'Grade 10', section: 'A' }]
    });
    assert.equal(foreignPromotion.status, 404, 'school admin cannot promote students from another school');
    const teacherPromotion = await request('/api/admin/students/promote', teacherA, 'POST', {
      from_academic_year: '2027-2028', to_academic_year: '2028-2029',
      decisions: [{ student_id: newStudent.data.id, grade: 'Grade 9', section: 'A' }]
    });
    assert.equal(teacherPromotion.status, 403, 'teachers cannot perform student promotions');

    const rollbackLogin = 'rollback-student-' + randomUUID();
    const rollbackResponse = await request('/api/users', schoolAdminA, 'POST', {
      full_name: 'Must Roll Back', login_id: rollbackLogin, role: 'student',
      grade: 'INTEGRATION_FAIL_ENROLLMENT', section: 'X'
    });
    assert.equal(rollbackResponse.status, 409, 'enrollment failure rejects student creation');
    const rolledBackUser = await pool.query('SELECT id FROM users WHERE login_id=$1', [rollbackLogin]);
    assert.equal(rolledBackUser.rowCount, 0, 'failed enrollment must not leave an orphan student account');

    const csvGoodLogin = 'csv-good-' + randomUUID();
    const csvBadLogin = 'csv-bad-' + randomUUID();
    const csvImport = await request('/api/users/import-csv', schoolAdminA, 'POST', {
      academic_year: '2026-2027',
      csv: 'full_name,login_id,grade,section\nCSV Good,' + csvGoodLogin + ',Grade 8,A\nCSV Bad,' + csvBadLogin + ',INTEGRATION_FAIL_ENROLLMENT,B'
    });
    assert.equal(csvImport.status, 201);
    assert.equal(csvImport.data.created_count, 1, 'valid CSV row is committed');
    assert.equal(csvImport.data.failed_count, 1, 'failed CSV row is reported');
    assert.equal((await pool.query('SELECT id FROM users WHERE login_id=$1', [csvGoodLogin])).rowCount, 1);
    const csvEnrollmentYear = await pool.query('SELECT e.academic_year FROM enrollments e JOIN users u ON u.id=e.student_id WHERE u.login_id=$1', [csvGoodLogin]);
    assert.equal(csvEnrollmentYear.rows[0]?.academic_year, '2027-2028', 'CSV import always uses the school current academic year, ignoring a supplied year');
    assert.equal((await pool.query('SELECT id FROM users WHERE login_id=$1', [csvBadLogin])).rowCount, 0,
      'failed CSV enrollment must roll back its student account');

    for (const student of [studentA, studentB, studentC]) {
      await pool.query(
        'INSERT INTO enrollments(school_id,student_id,grade,section,academic_year,status) VALUES($1,$2,$3,$4,$5,$6)',
        [student.school_id, student.id, student.grade, student.section, student.school_id===schoolA?'2027-2028':'2026-2027', 'active']
      );
    }
    const unconfiguredGradePromotion = await request('/api/admin/students/promote', schoolAdminA, 'POST', {
      from_academic_year: '2027-2028', to_academic_year: '2028-2029',
      decisions: [{ student_id: studentB.id, grade: 'Grade 99', section: 'B' }]
    });
    assert.equal(unconfiguredGradePromotion.status, 400, 'promotion cannot target a grade not configured by the school');

    const bookA = (await pool.query(
      'INSERT INTO books(school_id,title,subject,grade,created_by) VALUES($1,$2,$3,$4,$5) RETURNING id',
      [schoolA, 'Integration Math A', 'Mathematics', 'Grade 6', teacherA.id]
    )).rows[0].id;
    const bookB = (await pool.query(
      'INSERT INTO books(school_id,title,subject,grade,created_by) VALUES($1,$2,$3,$4,$5) RETURNING id',
      [schoolB, 'Integration Math B', 'Mathematics', 'Grade 6', teacherB.id]
    )).rows[0].id;
    const unitA = (await pool.query(
      'INSERT INTO units(book_id,unit_number,title) VALUES($1,$2,$3) RETURNING id',
      [bookA, 1, 'Book A Unit']
    )).rows[0].id;
    const unitB = (await pool.query(
      'INSERT INTO units(book_id,unit_number,title) VALUES($1,$2,$3) RETURNING id',
      [bookB, 1, 'Book B Unit']
    )).rows[0].id;

    const protectedBookDelete = await request('/api/books/' + bookA, schoolAdminA, 'DELETE');
    assert.equal(protectedBookDelete.status, 409, 'a book with units and linked teaching data cannot be deleted');
    assert.equal((await pool.query('SELECT id FROM books WHERE id=$1 AND school_id=$2', [bookA, schoolA])).rowCount, 1,
      'blocked book deletion preserves the book');
    assert.equal((await pool.query('SELECT id FROM units WHERE id=$1 AND book_id=$2', [unitA, bookA])).rowCount, 1,
      'blocked book deletion preserves its unit');

    const emptyBook = (await pool.query(
      'INSERT INTO books(school_id,title,subject,grade,created_by) VALUES($1,$2,$3,$4,$5) RETURNING id',
      [schoolA, 'Empty removable book ' + randomUUID(), 'Science', 'Grade 6', schoolAdminA.id]
    )).rows[0].id;
    await pool.query(
      'INSERT INTO student_questions(school_id,student_id,book_id,question_text) VALUES($1,$2,$3,$4)',
      [schoolA, studentA.id, emptyBook, 'Question linked to a book without units']
    );
    const questionLinkedBookDelete = await request('/api/books/' + emptyBook, schoolAdminA, 'DELETE');
    assert.equal(questionLinkedBookDelete.status, 409, 'a book referenced by student questions cannot be deleted');
    assert.equal((await pool.query('SELECT id FROM books WHERE id=$1', [emptyBook])).rowCount, 1,
      'blocked deletion preserves a book referenced by student questions');
    await pool.query('DELETE FROM student_questions WHERE book_id=$1', [emptyBook]);

    const emptyBookDelete = await request('/api/books/' + emptyBook, schoolAdminA, 'DELETE');
    assert.equal(emptyBookDelete.status, 200, 'an empty unlinked book can still be deleted');
    assert.equal((await pool.query('SELECT id FROM books WHERE id=$1', [emptyBook])).rowCount, 0);

    const assignmentA = (await pool.query(
      'INSERT INTO teacher_assignments(school_id,teacher_id,subject) VALUES($1,$2,$3) RETURNING id',
      [schoolA, teacherA.id, 'Mathematics']
    )).rows[0].id;
    const assignmentB = (await pool.query(
      'INSERT INTO teacher_assignments(school_id,teacher_id,subject) VALUES($1,$2,$3) RETURNING id',
      [schoolB, teacherB.id, 'Mathematics']
    )).rows[0].id;
    for (const [assignment, book, section] of [
      [assignmentA, bookA, 'A'], [assignmentA, bookA, 'B'], [assignmentB, bookB, 'A']
    ]) {
      await pool.query(
        'INSERT INTO teacher_assignment_grades(assignment_id,grade,section,book_id,status) VALUES($1,$2,$3,$4,$5)',
        [assignment, 'Grade 6', section, book, 'active']
      );
    }

    // School-admin assessment report routes are scoped by school and retain the
    // student's result against the enrollment year in which the assessment ran.
    // studentA already has an active 2027-2028 enrollment from the shared
    // fixture above; add only the historical enrollment needed by this report.
    await pool.query(
      "INSERT INTO enrollments(school_id,student_id,grade,section,academic_year,status) VALUES($1,$2,'Grade 6','A','2026-2027','completed')",
      [schoolA, studentA.id]
    );
    const reportAssessment = (await pool.query(
      "INSERT INTO assessments(school_id,academic_year,teacher_id,assignment_id,book_id,grade,section,assessment_type,title,delivery_mode,max_score,status) VALUES($1,'2027-2028',$2,$3,$4,'Grade 6','A','monthly','Admin report current-year test','paper',20,'published') RETURNING id",
      [schoolA, teacherA.id, assignmentA, bookA]
    )).rows[0].id;
    const historicalReportAssessment = (await pool.query(
      "INSERT INTO assessments(school_id,academic_year,teacher_id,assignment_id,book_id,grade,section,assessment_type,title,delivery_mode,max_score,status) VALUES($1,'2026-2027',$2,$3,$4,'Grade 6','A','final','Admin report historical test','paper',100,'closed') RETURNING id",
      [schoolA, teacherA.id, assignmentA, bookA]
    )).rows[0].id;
    await pool.query(
      "INSERT INTO assessment_results(assessment_id,school_id,academic_year,student_id,result_source,score,max_score,recorded_by,feedback) VALUES($1,$2,'2027-2028',$3,'paper',17,20,$4,'Current-year paper result')",
      [reportAssessment, schoolA, studentA.id, schoolAdminA.id]
    );
    await pool.query(
      "INSERT INTO assessment_results(assessment_id,school_id,academic_year,student_id,result_source,score,max_score,recorded_by,feedback) VALUES($1,$2,'2026-2027',$3,'paper',82,100,$4,'Historical paper result')",
      [historicalReportAssessment, schoolA, studentA.id, schoolAdminA.id]
    );
    const adminAssessments = await request('/api/admin/assessments?academic_year=2027-2028&assessment_type=monthly', schoolAdminA);
    assert.equal(adminAssessments.status, 200, 'school admin can list assessments for a selected school year and type');
    assert.ok(adminAssessments.data.some(x => x.id === reportAssessment), 'assessment list includes matching current-year assessment');
    assert.equal(adminAssessments.data.some(x => x.id === historicalReportAssessment), false, 'assessment list excludes other academic years');
    assert.equal((await request('/api/admin/assessments?academic_year=2026-2027', schoolAdminA)).data.some(x => x.id === historicalReportAssessment), true,
      'school admin can explicitly review historical-year assessments');
    assert.equal((await request('/api/admin/assessments?academic_year=20xx-2027', schoolAdminA)).status, 400,
      'invalid academic-year filters are rejected');
    assert.equal((await request('/api/admin/assessments', teacherA)).status, 403,
      'teachers cannot access school-admin assessment overview');
    assert.equal((await request('/api/admin/assessments', schoolAdminB)).data.some(x => x.id === reportAssessment), false,
      'another school admin cannot see assessments from this school');
    const adminAssessmentReport = await request('/api/admin/assessments/' + reportAssessment + '/report', schoolAdminA);
    assert.equal(adminAssessmentReport.status, 200, 'school admin can open a result report in their own school');
    const studentPaperResult = adminAssessmentReport.data.students.find(x => x.student_id === studentA.id);
    assert.equal(studentPaperResult.score, '17.00', 'report includes the paper score for the assessment year');
    assert.equal(studentPaperResult.result_source, 'paper');
    assert.equal(studentPaperResult.feedback, 'Current-year paper result');
    assert.equal((await request('/api/admin/assessments/' + reportAssessment + '/report', schoolAdminB)).status, 404,
      'a different school cannot open another school assessment report');
    const historicalAssessmentReport = await request('/api/admin/assessments/' + historicalReportAssessment + '/report', schoolAdminA);
    assert.equal(historicalAssessmentReport.status, 200, 'historical assessment report remains accessible to its school');
    assert.equal(historicalAssessmentReport.data.students.find(x => x.student_id === studentA.id).score, '82.00',
      'historical score remains linked to the completed enrollment year after student promotion');
    assert.equal((await request('/api/student/assessments/' + historicalReportAssessment, studentA)).status, 200,
      'student can reopen a historical closed assessment after the school year advances');
    assert.equal((await request('/api/student/assessments', studentA)).data.some(x => x.id === historicalReportAssessment), true,
      'student assessment list includes historical assessments in the frozen audience');
    const historicalTeacherResults = await request('/api/teacher/assessments/' + historicalReportAssessment + '/results', teacherA);
    assert.equal(historicalTeacherResults.status, 200,
      'teacher can review a historical assessment after the school year advances');
    assert.ok(historicalTeacherResults.data.students.some(x => x.student_id === studentA.id),
      'historical teacher result roster uses the frozen audience');

    // Result-email release is per-assessment, admin-only, and never exposes or stores
    // the recipient address. Use a closed historical final result so this test
    // never attempts a real external email delivery.
    assert.equal((await request('/api/admin/assessments/' + historicalReportAssessment + '/email-release', teacherA, 'PUT', {approved:true})).status, 403,
      'teachers cannot approve result email release');
    assert.equal((await request('/api/student/assessments/' + historicalReportAssessment + '/email-result', studentA, 'POST', {email:'student@example.com'})).status, 404,
      'students cannot request an email before admin approval');
    const releaseApproval = await request('/api/admin/assessments/' + historicalReportAssessment + '/email-release', schoolAdminA, 'PUT', {approved:true});
    assert.equal(releaseApproval.status, 200);
    assert.equal(releaseApproval.data.approved, true);
    assert.equal((await request('/api/admin/assessments/' + historicalReportAssessment + '/email-release', schoolAdminB, 'PUT', {approved:true})).status, 404,
      'another school cannot approve this assessment email release');
    assert.equal((await request('/api/admin/assessments/' + historicalReportAssessment + '/email-release', schoolAdminA, 'PUT', {approved:'yes'})).status, 400,
      'email release approval requires a boolean');
    assert.equal((await request('/api/student/assessments/' + historicalReportAssessment + '/email-result', studentA, 'POST', {email:'not-an-email'})).status, 400,
      'student email address is validated before delivery');
    const pendingEmail = await request('/api/student/assessments/' + historicalReportAssessment + '/email-result', studentA, 'POST', {email:'student@example.com'});
    assert.equal(pendingEmail.status, 404, 'admin release alone cannot send a result before teacher approval');
    await pool.query("UPDATE assessment_results SET teacher_approved=true,teacher_approved_by=$1,teacher_approved_at=now() WHERE assessment_id=$2 AND student_id=$3", [teacherA.id, historicalReportAssessment, studentA.id]);
    const studentEmailLogs = await pool.query(
      'SELECT status,provider_message_id FROM assessment_email_delivery_logs WHERE assessment_id=$1 AND student_id=$2',
      [historicalReportAssessment, studentA.id]
    );
    assert.equal(studentEmailLogs.rowCount, 0, 'invalid or unapproved requests do not create delivery records or store an email address');

    // Exercise the successful delivery path with a mocked Brevo response.
    // The test verifies the address is passed transiently to the provider,
    // while only delivery metadata is persisted.
    const emailSent = await request('/api/student/assessments/' + historicalReportAssessment + '/email-result',
      studentA, 'POST', {email:'student@example.com'});
    assert.equal(emailSent.status, 200, 'approved final result can be delivered through the isolated mock provider');
    const sentEmailLog = await pool.query(
      'SELECT status,provider_message_id FROM assessment_email_delivery_logs WHERE assessment_id=$1 AND student_id=$2',
      [historicalReportAssessment, studentA.id]
    );
    assert.equal(sentEmailLog.rows[0].status, 'sent');
    assert.equal(sentEmailLog.rows[0].provider_message_id, 'mock-brevo-message-id');
    assert.equal((await request('/api/student/assessments/' + historicalReportAssessment + '/email-result',
      studentA, 'POST', {email:'another@example.com'})).status, 409,
      'a successful result email cannot be sent a second time');

    const releaseRevoke = await request('/api/admin/assessments/' + historicalReportAssessment + '/email-release', schoolAdminA, 'PUT', {approved:false});
    assert.equal(releaseRevoke.status, 200);
    assert.equal(releaseRevoke.data.approved, false);
    assert.equal((await request('/api/student/assessments/' + historicalReportAssessment + '/email-result', studentA, 'POST', {email:'student@example.com'})).status, 404,
      'revoking admin approval immediately blocks later student email requests');

    const extraHistoricalMonthly = (await pool.query(
      "INSERT INTO assessments(school_id,academic_year,teacher_id,assignment_id,book_id,grade,section,assessment_type,title,delivery_mode,max_score,status) VALUES($1,'2026-2027',$2,$3,$4,'Grade 6','A','monthly','Historical monthly test','paper',20,'closed') RETURNING id",
      [schoolA, teacherA.id, assignmentA, bookA]
    )).rows[0].id;
    await pool.query(
      "INSERT INTO assessment_results(assessment_id,school_id,academic_year,student_id,result_source,score,max_score,recorded_by,feedback,teacher_approved,teacher_approved_by,teacher_approved_at) VALUES($1,$2,'2026-2027',$3,'paper',16,20,$4,'Historical monthly result',true,$5,now())",
      [extraHistoricalMonthly, schoolA, studentA.id, schoolAdminA.id, teacherA.id]
    );
    const annualReport = await request('/api/admin/annual-grade-report?academic_year=2026-2027&grade=Grade%206&section=A', schoolAdminA);
    assert.equal(annualReport.status, 200, 'school admin can open the annual grade report for a selected historical year and class');
    const annualStudentBook = annualReport.data.rows.find(x => x.student_id === studentA.id && x.book_id === bookA);
    assert.ok(annualStudentBook, 'annual report groups student results by course');
    assert.equal(annualStudentBook.monthly_exam_count, 1);
    assert.equal(annualStudentBook.monthly_recorded_count, 1);
    assert.equal(annualStudentBook.monthly_score, '16.00');
    assert.equal(annualStudentBook.monthly_max_score, '20.00');
    assert.equal(annualStudentBook.final_exam_count, 1);
    assert.equal(annualStudentBook.final_score, '82.00');
    assert.equal(annualStudentBook.result_status, 'complete');
    assert.equal((await request('/api/admin/annual-grade-report?academic_year=20xx-2027', schoolAdminA)).status, 400,
      'annual report rejects an invalid academic year');
    assert.equal((await request('/api/admin/annual-grade-report', teacherA)).status, 403,
      'teachers cannot access the school annual grade report');
    assert.equal((await request('/api/admin/annual-grade-report?academic_year=2026-2027', schoolAdminB)).data.rows.length, 0,
      'annual grade report is isolated by school');
    const excelResponse = await fetch(base + '/api/admin/export/students.xlsx?academic_year=2026-2027&grade=Grade%206&section=A', {
      headers: { authorization: 'Bearer ' + token(schoolAdminA) }
    });
    assert.equal(excelResponse.status, 200, 'school admin can download the Excel workbook');
    assert.match(excelResponse.headers.get('content-type') || '', /spreadsheetml\.sheet/, 'export uses the XLSX content type');
    assert.match(excelResponse.headers.get('content-disposition') || '', /\.xlsx/, 'export is named as an Excel workbook');
    const excelBytes = Buffer.from(await excelResponse.arrayBuffer());
    assert.equal(excelBytes.subarray(0, 4).toString('hex'), '504b0304', 'export is a valid ZIP-based XLSX package');
    const excelStudentName = (await pool.query('SELECT full_name FROM users WHERE id=$1', [studentA.id])).rows[0].full_name;
    assert.ok(excelBytes.includes(Buffer.from(excelStudentName)), 'workbook contains the selected school student');
    assert.equal((await request('/api/admin/export/students.xlsx?academic_year=20xx-2027', schoolAdminA)).status, 400,
      'Excel export rejects an invalid academic year');
    assert.equal((await request('/api/admin/export/students.xlsx?academic_year=2026-2027', teacherA)).status, 403,
      'teachers cannot download student and grade exports');
    const otherSchoolExcel = await fetch(base + '/api/admin/export/students.xlsx?academic_year=2026-2027', {
      headers: { authorization: 'Bearer ' + token(schoolAdminB) }
    });
    assert.equal(otherSchoolExcel.status, 200);
    const otherSchoolBytes = Buffer.from(await otherSchoolExcel.arrayBuffer());
    assert.equal(otherSchoolBytes.includes(Buffer.from(excelStudentName)), false,
      'Excel export never includes students from another school');

    // Teacher grading and paper-score entry are restricted to the teacher who
    // owns the assessment; student and unrelated teacher roles cannot write.
    const unrelatedTeacherA = await addUser(schoolA, 'Unrelated Teacher A ' + randomUUID(), 'teacher');
    const deniedPaperByOtherTeacher = await request('/api/teacher/assessments/' + reportAssessment + '/paper-results', unrelatedTeacherA, 'POST', {
      results: [{ student_id: studentA.id, score: 18, feedback: 'Unauthorized edit' }]
    });
    assert.equal(deniedPaperByOtherTeacher.status, 404, 'another teacher in the same school cannot enter paper results for this assessment');
    const deniedPaperByForeignTeacher = await request('/api/teacher/assessments/' + reportAssessment + '/paper-results', teacherB, 'POST', {
      results: [{ student_id: studentA.id, score: 18 }]
    });
    assert.equal(deniedPaperByForeignTeacher.status, 404, 'a teacher from another school cannot enter paper results');
    const deniedPaperByStudent = await request('/api/teacher/assessments/' + reportAssessment + '/paper-results', studentA, 'POST', {
      results: [{ student_id: studentA.id, score: 18 }]
    });
    assert.equal(deniedPaperByStudent.status, 403, 'students cannot enter paper results');
    assert.equal((await request('/api/teacher/assessments/' + reportAssessment + '/results/' + studentA.id + '/approve', unrelatedTeacherA, 'POST')).status, 404,
      'another teacher cannot approve this result');
    assert.equal((await request('/api/teacher/assessments/' + reportAssessment + '/results/' + studentA.id + '/approve', studentA, 'POST')).status, 403,
      'students cannot approve their own results');
    const approvedPaper = await request('/api/teacher/assessments/' + reportAssessment + '/results/' + studentA.id + '/approve', teacherA, 'POST');
    assert.equal(approvedPaper.status, 200, 'the assessment owner can explicitly approve a result');
    assert.equal(approvedPaper.data.teacher_approved, true);
    const savedPaperUpdate = await request('/api/teacher/assessments/' + reportAssessment + '/paper-results', teacherA, 'POST', {
      results: [{ student_id: studentA.id, score: 19, feedback: 'Verified paper score update' }]
    });
    assert.equal(savedPaperUpdate.status, 200, 'the assessment owner can record paper results for an enrolled student');
    assert.equal(savedPaperUpdate.data.saved[0].score, '19.00');
    const paperResultAfterUpdate = await pool.query(
      'SELECT score,recorded_by,feedback,teacher_approved,teacher_approved_by FROM assessment_results WHERE assessment_id=$1 AND student_id=$2',
      [reportAssessment, studentA.id]
    );
    assert.deepEqual([paperResultAfterUpdate.rows[0].score, paperResultAfterUpdate.rows[0].recorded_by, paperResultAfterUpdate.rows[0].feedback, paperResultAfterUpdate.rows[0].teacher_approved, paperResultAfterUpdate.rows[0].teacher_approved_by],
      ['19.00', teacherA.id, 'Verified paper score update', true, teacherA.id],
      'paper result updates are attributed to the authorized teacher');

    const essayAssessment = (await pool.query(
      "INSERT INTO assessments(school_id,academic_year,teacher_id,assignment_id,book_id,grade,section,assessment_type,title,delivery_mode,max_score,max_attempts,status) VALUES($1,'2027-2028',$2,$3,$4,'Grade 6','A','midterm','Essay grading authorization test','online',10,1,'published') RETURNING id",
      [schoolA, teacherA.id, assignmentA, bookA]
    )).rows[0].id;
    const essayQuestion = (await pool.query(
      "INSERT INTO assessment_questions(assessment_id,question_text,question_type,options,points,position) VALUES($1,'Explain your answer','essay','[]'::jsonb,10,1) RETURNING id",
      [essayAssessment]
    )).rows[0].id;
    const essayAttempt = (await pool.query(
      "INSERT INTO assessment_attempts(assessment_id,school_id,academic_year,student_id,attempt_number,status,submitted_at) VALUES($1,$2,'2027-2028',$3,1,'submitted',now()) RETURNING id",
      [essayAssessment, schoolA, studentA.id]
    )).rows[0].id;
    await pool.query(
      "INSERT INTO assessment_answers(attempt_id,question_id,answer_text) VALUES($1,$2,'My essay answer')",
      [essayAttempt, essayQuestion]
    );
    assert.equal((await request('/api/teacher/assessments/attempts/' + essayAttempt + '/grade', unrelatedTeacherA, 'POST', {
      score: 8, feedback: 'Unauthorized grading'
    })).status, 404, 'another teacher cannot grade an attempt they do not own');
    assert.equal((await request('/api/teacher/assessments/attempts/' + essayAttempt + '/grade', studentA, 'POST', {
      score: 8, feedback: 'Student grading'
    })).status, 403, 'students cannot grade assessment attempts');
    const gradedEssay = await request('/api/teacher/assessments/attempts/' + essayAttempt + '/grade', teacherA, 'POST', {
      score: 8, feedback: 'Good explanation'
    });
    assert.equal(gradedEssay.status, 200, 'the owning teacher can grade a submitted essay attempt');
    assert.equal(gradedEssay.data.score, '8.00');
    const essayResult = await pool.query(
      'SELECT score,result_source,recorded_by,teacher_approved,teacher_approved_by FROM assessment_results WHERE assessment_id=$1 AND student_id=$2',
      [essayAssessment, studentA.id]
    );
    assert.deepEqual([essayResult.rows[0].score,essayResult.rows[0].result_source,essayResult.rows[0].recorded_by,essayResult.rows[0].teacher_approved,essayResult.rows[0].teacher_approved_by],
      ['8.00','online',teacherA.id,true,teacherA.id], 'graded online result is preserved and approved by the teacher in the assessment results ledger');

    // Online assessment security: hide question content before opening, keep
    // answer keys private, bind attempts to their owner, and enforce duration
    // and maximum attempts on the server.
    const futureOnlineAssessment = (await pool.query(
      "INSERT INTO assessments(school_id,academic_year,teacher_id,assignment_id,book_id,grade,section,assessment_type,title,delivery_mode,duration_minutes,max_score,max_attempts,starts_at,ends_at,status) VALUES($1,'2027-2028',$2,$3,$4,'Grade 6','A','monthly','Future online security test','online',30,10,1,now()+interval '1 hour',now()+interval '2 hours','published') RETURNING id",
      [schoolA, teacherA.id, assignmentA, bookA]
    )).rows[0].id;
    const futureQuestion = (await pool.query(
      "INSERT INTO assessment_questions(assessment_id,question_text,question_type,options,correct_answer,points,position) VALUES($1,'Which answer is correct?','multiple_choice',$2::jsonb,'A',10,1) RETURNING id",
      [futureOnlineAssessment, JSON.stringify(['A','B'])]
    )).rows[0].id;
    const futureDetails = await request('/api/student/assessments/' + futureOnlineAssessment, studentA);
    assert.equal(futureDetails.status, 200, 'student can view published assessment details before the exam window');
    assert.deepEqual(futureDetails.data.questions, [], 'question content stays hidden before the opening time');
    assert.equal((await request('/api/student/assessments/' + futureOnlineAssessment + '/start', studentA, 'POST', {})).status, 404,
      'student cannot start an online assessment before its opening time');
    await pool.query("UPDATE assessments SET starts_at=now()-interval '1 minute',ends_at=now()+interval '1 hour' WHERE id=$1", [futureOnlineAssessment]);
    const openDetails = await request('/api/student/assessments/' + futureOnlineAssessment, studentA);
    assert.equal(openDetails.data.questions.length, 1, 'questions become visible during the allowed exam window');
    assert.equal(Object.hasOwn(openDetails.data.questions[0], 'correct_answer'), false,
      'student question payload never contains the correct answer');
    const startedAttempt = await request('/api/student/assessments/' + futureOnlineAssessment + '/start', studentA, 'POST', {});
    assert.equal(startedAttempt.status, 201, 'eligible student can start an open online assessment');
    const ownedAttemptId = startedAttempt.data.attempt.id;
    const foreignAttemptSubmit = await request('/api/student/assessments/' + futureOnlineAssessment + '/submit', studentB, 'POST', {
      attempt_id: ownedAttemptId, answers: [{ question_id: futureQuestion, answer_text: 'A' }]
    });
    assert.equal(foreignAttemptSubmit.status, 404, 'another student cannot submit an attempt they do not own');
    const closedWindow = (await pool.query(
      "INSERT INTO assessments(school_id,academic_year,teacher_id,assignment_id,book_id,grade,section,assessment_type,title,delivery_mode,duration_minutes,max_score,max_attempts,starts_at,ends_at,status) VALUES($1,'2027-2028',$2,$3,$4,'Grade 6','A','monthly','Expired duration security test','online',1,10,2,now()-interval '1 hour',now()+interval '1 hour','published') RETURNING id",
      [schoolA, teacherA.id, assignmentA, bookA]
    )).rows[0].id;
    const expiredQuestion = (await pool.query(
      "INSERT INTO assessment_questions(assessment_id,question_text,question_type,options,correct_answer,points,position) VALUES($1,'Choose A','multiple_choice',$2::jsonb,'A',10,1) RETURNING id",
      [closedWindow, JSON.stringify(['A','B'])]
    )).rows[0].id;
    const expiredStart = await request('/api/student/assessments/' + closedWindow + '/start', studentA, 'POST', {});
    assert.equal(expiredStart.status, 201);
    await pool.query("UPDATE assessment_attempts SET started_at=now()-interval '2 minutes' WHERE id=$1", [expiredStart.data.attempt.id]);
    const expiredSubmit = await request('/api/student/assessments/' + closedWindow + '/submit', studentA, 'POST', {
      attempt_id: expiredStart.data.attempt.id, answers: [{ question_id: expiredQuestion, answer_text: 'A' }]
    });
    assert.equal(expiredSubmit.status, 409, 'server rejects submissions after the allowed attempt duration');
    const oneAttemptAssessment = (await pool.query(
      "INSERT INTO assessments(school_id,academic_year,teacher_id,assignment_id,book_id,grade,section,assessment_type,title,delivery_mode,max_score,max_attempts,starts_at,ends_at,status) VALUES($1,'2027-2028',$2,$3,$4,'Grade 6','A','midterm','Maximum attempts security test','online',10,1,now()-interval '1 minute',now()+interval '1 hour','published') RETURNING id",
      [schoolA, teacherA.id, assignmentA, bookA]
    )).rows[0].id;
    const oneAttemptQuestion = (await pool.query(
      "INSERT INTO assessment_questions(assessment_id,question_text,question_type,options,correct_answer,points,position) VALUES($1,'Choose A','multiple_choice',$2::jsonb,'A',10,1) RETURNING id",
      [oneAttemptAssessment, JSON.stringify(['A','B'])]
    )).rows[0].id;
    const oneAttemptStart = await request('/api/student/assessments/' + oneAttemptAssessment + '/start', studentA, 'POST', {});
    assert.equal(oneAttemptStart.status, 201);
    const oneAttemptSubmit = await request('/api/student/assessments/' + oneAttemptAssessment + '/submit', studentA, 'POST', {
      attempt_id: oneAttemptStart.data.attempt.id, answers: [{ question_id: oneAttemptQuestion, answer_text: 'A' }]
    });
    assert.equal(oneAttemptSubmit.status, 201, 'student can submit a valid attempt');
    assert.equal(oneAttemptSubmit.data.result.score, '10.00', 'objective answers are scored on the server');
    const objectiveApprovalState = await pool.query('SELECT teacher_approved FROM assessment_results WHERE assessment_id=$1 AND student_id=$2',[oneAttemptAssessment,studentA.id]);
    assert.equal(objectiveApprovalState.rows[0].teacher_approved,false,'automatic objective grading remains pending until teacher approval');
    const pendingStudentList = await request('/api/student/assessments', studentA);
    const pendingStudentResult = pendingStudentList.data.find(x => x.id === oneAttemptAssessment);
    assert.ok(pendingStudentResult, 'student can still see the published assessment while its result awaits approval');
    assert.deepEqual([pendingStudentResult.score,pendingStudentResult.result_max_score,pendingStudentResult.result_source], [null,null,null],
      'student assessment list hides unapproved score, maximum score, and result source');
    const pendingStudentDetails = await request('/api/student/assessments/' + oneAttemptAssessment, studentA);
    assert.deepEqual([pendingStudentDetails.data.score,pendingStudentDetails.data.result_max_score,pendingStudentDetails.data.result_feedback], [null,null,null],
      'student assessment details hide unapproved score, maximum score, and feedback');
    assert.equal(pendingStudentDetails.data.teacher_approved,false, 'student UI can show that teacher approval is still pending without exposing the score');
    const pendingStudentHistory = await request('/api/student/assessment-results', studentA);
    assert.equal(pendingStudentHistory.data.some(x => x.title === 'Maximum attempts security test'), false,
      'student result history hides unapproved grades');
    const autoApproved = await request('/api/teacher/assessments/' + oneAttemptAssessment + '/results/' + studentA.id + '/approve', teacherA, 'POST');
    assert.equal(autoApproved.status,200,'teacher can approve an automatically graded objective result');
    assert.equal(autoApproved.data.teacher_approved,true);
    const approvedStudentList = await request('/api/student/assessments', studentA);
    const approvedStudentResult = approvedStudentList.data.find(x => x.id === oneAttemptAssessment);
    assert.deepEqual([approvedStudentResult.score,approvedStudentResult.result_max_score], ['10.00','10.00'],
      'student assessment list reveals the score only after teacher approval');
    const approvedStudentDetails = await request('/api/student/assessments/' + oneAttemptAssessment, studentA);
    assert.deepEqual([approvedStudentDetails.data.score,approvedStudentDetails.data.result_max_score], ['10.00','10.00'],
      'student assessment details reveal the score only after teacher approval');
    const approvedStudentHistory = await request('/api/student/assessment-results', studentA);
    assert.ok(approvedStudentHistory.data.some(x => x.title === 'Maximum attempts security test' && x.score === '10.00'),
      'student result history reveals the grade only after teacher approval');
    const exceededAttempts = await request('/api/student/assessments/' + oneAttemptAssessment + '/start', studentA, 'POST', {});
    assert.equal(exceededAttempts.status, 409, 'student cannot exceed the configured maximum attempt count');

    const concurrentAssessment = (await pool.query(
      "INSERT INTO assessments(school_id,academic_year,teacher_id,assignment_id,book_id,grade,section,assessment_type,title,delivery_mode,max_score,max_attempts,status) VALUES($1,'2027-2028',$2,$3,$4,'Grade 6','A','monthly','Concurrent start security test','online',10,1,'published') RETURNING id",
      [schoolA, teacherA.id, assignmentA, bookA]
    )).rows[0].id;
    await pool.query(
      "INSERT INTO assessment_questions(assessment_id,question_text,question_type,options,correct_answer,points,position) VALUES($1,'Choose A','multiple_choice',$2::jsonb,'A',10,1)",
      [concurrentAssessment, JSON.stringify(['A','B'])]
    );
    const concurrentStarts = await Promise.all([
      request('/api/student/assessments/' + concurrentAssessment + '/start', studentA, 'POST', {}),
      request('/api/student/assessments/' + concurrentAssessment + '/start', studentA, 'POST', {})
    ]);
    assert.ok(concurrentStarts.every(x => x.status === 201 || x.status === 200),
      'simultaneous start requests resume or create an allowed attempt without a race failure');
    assert.equal(concurrentStarts[0].data.attempt.id, concurrentStarts[1].data.attempt.id,
      'simultaneous start requests cannot create duplicate attempts for the same student');
    const concurrentAttemptCount = await pool.query(
      'SELECT count(*)::int AS count FROM assessment_attempts WHERE assessment_id=$1 AND student_id=$2',
      [concurrentAssessment, studentA.id]
    );
    assert.equal(concurrentAttemptCount.rows[0].count, 1,
      'database contains exactly one attempt after simultaneous start requests');

    const historicalBook = (await pool.query(
      'INSERT INTO books(school_id,title,subject,grade,created_by) VALUES($1,$2,$3,$4,$5) RETURNING id',
      [schoolA, 'Historical assigned book ' + randomUUID(), 'Mathematics', 'Grade 6', schoolAdminA.id]
    )).rows[0].id;
    const historicalGradeLink = (await pool.query(
      "INSERT INTO teacher_assignment_grades(assignment_id,grade,section,book_id,status,academic_year) VALUES($1,'Grade 6','H',$2,'inactive','2026-2027') RETURNING id",
      [assignmentA, historicalBook]
    )).rows[0].id;
    assert.equal((await request('/api/admin/assignments/' + assignmentA + '/grades/' + historicalGradeLink + '/reactivate', schoolAdminA, 'POST')).status, 404,
      'school admin cannot reactivate an assignment from a previous academic year');
    assert.equal((await pool.query('SELECT status FROM teacher_assignment_grades WHERE id=$1', [historicalGradeLink])).rows[0].status, 'inactive',
      'historical assignment remains preserved and inactive after attempted reactivation');
    const historicalActiveGradeLink = (await pool.query(
      "INSERT INTO teacher_assignment_grades(assignment_id,grade,section,book_id,status,academic_year) VALUES($1,'Grade 6','I',$2,'active','2026-2027') RETURNING id",
      [assignmentA, historicalBook]
    )).rows[0].id;
    assert.equal((await request('/api/teacher/assignments/' + assignmentA + '/grades/' + historicalActiveGradeLink, schoolAdminA, 'DELETE')).status, 404,
      'school admin cannot deactivate an assignment from a previous academic year');
    assert.equal((await pool.query('SELECT status FROM teacher_assignment_grades WHERE id=$1', [historicalActiveGradeLink])).rows[0].status, 'active',
      'historical active assignment remains unchanged after attempted deactivation');
    const changeHistoricalBook = await request('/api/books/' + historicalBook, schoolAdminA, 'PUT', {
      title: 'Historical assigned book', subject: 'Science', grade: 'Grade 7'
    });
    assert.equal(changeHistoricalBook.status, 409,
      'subject or grade cannot change while even an inactive historical assignment references the book');

    const addLesson = async (school, teacher, assignment, book, section, title) => (await pool.query(
      'INSERT INTO teacher_lesson_sessions(school_id,teacher_id,assignment_id,grade,section,book_id,title,lesson_title,status,lesson_content) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING id',
      [school, teacher, assignment, 'Grade 6', section, book, 'Lesson', title, 'published', 'Integration lesson body']
    )).rows[0].id;
    const lessonA = await addLesson(schoolA, teacherA.id, assignmentA, bookA, 'A', 'Section A lesson');
    const lessonB = await addLesson(schoolA, teacherA.id, assignmentA, bookA, 'B', 'Section B lesson');
    const lessonC = await addLesson(schoolB, teacherB.id, assignmentB, bookB, 'A', 'School B lesson');
    const lessonWithNote = await addLesson(schoolA, teacherA.id, assignmentA, bookA, 'C', 'Lesson protected by teacher note');
    await pool.query(
      "INSERT INTO teacher_lesson_notes(session_id,teacher_id,visibility,content) VALUES($1,$2,'private','Keep this teacher note')",
      [lessonWithNote, teacherA.id]
    );
    const lessonWithWhiteboard = await addLesson(schoolA, teacherA.id, assignmentA, bookA, 'D', 'Lesson protected by whiteboard');
    await pool.query(
      "INSERT INTO whiteboard_pages(session_id,page_number,elements) VALUES($1,1,$2::jsonb)",
      [lessonWithWhiteboard, JSON.stringify([{ type: 'text', text: 'Keep this whiteboard content' }])]
    );
    await pool.query("INSERT INTO teacher_assignment_grades(assignment_id,grade,section,book_id,status,academic_year) VALUES($1,'Grade 6','A',$2,'active','2026-2027')", [assignmentA, bookA]);
    const oldYearLesson = (await pool.query("INSERT INTO teacher_lesson_sessions(school_id,teacher_id,assignment_id,grade,section,book_id,title,lesson_title,status,lesson_content,academic_year) VALUES($1,$2,$3,'Grade 6','A',$4,'Old year lesson','Old year lesson','published','This belongs to the previous academic year','2026-2027') RETURNING id", [schoolA, teacherA.id, assignmentA, bookA])).rows[0].id;
    const oldYearConversation = (await pool.query(
      "INSERT INTO lesson_conversations(school_id,lesson_id,student_id,teacher_id) VALUES($1,$2,$3,$4) RETURNING id",
      [schoolA, oldYearLesson, studentA.id, teacherA.id]
    )).rows[0].id;
    await pool.query(
      "INSERT INTO lesson_messages(conversation_id,sender_id,sender_role,message) VALUES($1,$2,'student','Previous-year message')",
      [oldYearConversation, studentA.id]
    );
    const teacherConversations = await request('/api/teacher/conversations', teacherA);
    assert.equal(teacherConversations.status, 200);
    assert.equal(teacherConversations.data.some(x => x.conversation_id === oldYearConversation), false,
      'teacher conversation list excludes lessons from previous academic years');
    assert.equal((await request('/api/teacher/conversations/' + oldYearConversation + '/messages', teacherA)).status, 404,
      'teacher cannot read messages from a previous-year lesson');
    assert.equal((await request('/api/teacher/conversations/' + oldYearConversation + '/messages', teacherA, 'POST', {
      message: 'Must not send in a previous-year lesson'
    })).status, 404, 'teacher cannot send messages to a previous-year lesson');

    const lessonsA = await request('/api/student/lessons', studentA);
    assert.equal(lessonsA.status, 200);
    assert.deepEqual(lessonsA.data.map(x => x.id), [lessonA], 'student A sees only section A lesson in the current academic year');
    assert.equal(lessonsA.data.some(x => x.id === oldYearLesson), false, 'student does not see a lesson from the previous academic year even when grade and section match');
    assert.equal((await request('/api/student/lessons/' + oldYearLesson, studentA)).status, 404, 'previous-year lesson detail is not accessible');
    const lessonsB = await request('/api/student/lessons', studentB);
    assert.equal(lessonsB.status, 200);
    assert.deepEqual(lessonsB.data.map(x => x.id), [lessonB], 'student B sees only section B lesson');
    const lessonsC = await request('/api/student/lessons', studentC);
    assert.equal(lessonsC.status, 200);
    assert.deepEqual(lessonsC.data.map(x => x.id), [lessonC], 'school B sees only its own lesson');

    assert.equal((await request('/api/student/lessons/' + lessonB, studentA)).status, 404);
    assert.equal((await request('/api/student/lessons/' + lessonC, studentA)).status, 404);

    const sent = await request('/api/student/lessons/' + lessonA + '/messages', studentA, 'POST', { message: 'Please explain this lesson.' });
    assert.equal(sent.status, 201);
    assert.equal((await request('/api/student/lessons/' + lessonB + '/messages', studentA)).status, 200);
    const studentConversationRowsBeforeDisable = await pool.query(
      'SELECT c.id, COUNT(m.id)::int AS message_count FROM lesson_conversations c LEFT JOIN lesson_messages m ON m.conversation_id=c.id WHERE c.id=$1 GROUP BY c.id',
      [sent.data.conversation_id]
    );
    assert.equal(studentConversationRowsBeforeDisable.rowCount, 1);
    await pool.query('UPDATE users SET is_active=false WHERE id=$1', [studentA.id]);
    assert.equal((await request('/api/me', studentA)).status, 401,
      'disabled student cannot continue using an existing token');
    assert.equal((await request('/api/student/lessons/' + lessonA + '/messages', studentA)).status, 401,
      'disabled student cannot read conversation messages');
    assert.equal((await request('/api/student/lessons/' + lessonA + '/messages', studentA, 'POST', {
      message: 'Must not send after account deactivation'
    })).status, 401, 'disabled student cannot send conversation messages');
    const studentConversationRowsAfterDisable = await pool.query(
      'SELECT c.id, COUNT(m.id)::int AS message_count FROM lesson_conversations c LEFT JOIN lesson_messages m ON m.conversation_id=c.id WHERE c.id=$1 GROUP BY c.id',
      [sent.data.conversation_id]
    );
    assert.deepEqual(studentConversationRowsAfterDisable.rows, studentConversationRowsBeforeDisable.rows,
      'deactivating a student preserves conversation and message history');
    await pool.query('UPDATE users SET is_active=true WHERE id=$1', [studentA.id]);
    let studentHardDeleteError;
    try {
      await pool.query('DELETE FROM users WHERE id=$1', [studentA.id]);
    } catch (error) {
      studentHardDeleteError = error;
    }
    assert.equal(studentHardDeleteError?.code, '23514',
      'hard deletion of any user account is blocked; accounts must be deactivated');
    const retainedConversationHistory = await pool.query(
      'SELECT c.id, COUNT(m.id)::int AS message_count FROM lesson_conversations c LEFT JOIN lesson_messages m ON m.conversation_id=c.id WHERE c.id=$1 GROUP BY c.id',
      [sent.data.conversation_id]
    );
    assert.deepEqual(retainedConversationHistory.rows, studentConversationRowsBeforeDisable.rows,
      'conversation and messages remain after a blocked hard-delete attempt');
    assert.equal((await request('/api/student/lessons/' + lessonC + '/messages', studentA, 'POST', { message: 'Unauthorized' })).status, 404);

    const studentMessageRevokeClient = await pool.connect();
    try {
      await studentMessageRevokeClient.query('BEGIN');
      await studentMessageRevokeClient.query(
        "UPDATE enrollments SET status='inactive' WHERE student_id=$1 AND school_id=$2 AND grade='Grade 6' AND section='A'",
        [studentA.id, schoolA]
      );
      let studentMessageSettled = false;
      const racingStudentMessage = request('/api/student/lessons/' + lessonA + '/messages', studentA, 'POST', {
        message: 'Attempt while enrollment is being revoked'
      }).finally(() => { studentMessageSettled = true; });
      await new Promise(resolve => setTimeout(resolve, 75));
      assert.equal(studentMessageSettled, false,
        'student message waits while enrollment revocation holds its row lock');
      await studentMessageRevokeClient.query('COMMIT');
      const racedStudentMessage = await racingStudentMessage;
      assert.equal(racedStudentMessage.status, 404,
        'student message is denied when enrollment revocation wins the row-lock race');
    } catch (e) {
      await studentMessageRevokeClient.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      studentMessageRevokeClient.release();
    }
    await pool.query(
      "UPDATE enrollments SET status='active' WHERE student_id=$1 AND school_id=$2 AND grade='Grade 6' AND section='A'",
      [studentA.id, schoolA]
    );

    const scheduledAt = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString();
    const scheduled = await request('/api/teacher/lessons/' + lessonA + '/schedule', teacherA, 'POST', {
      scheduled_at: scheduledAt
    });
    assert.equal(scheduled.status, 201, 'owning teacher can schedule their lesson');
    assert.equal(scheduled.data.lesson_id, lessonA);
    assert.equal((await request('/api/teacher/lessons/' + lessonA + '/schedule', teacherB, 'POST', {
      scheduled_at: scheduledAt
    })).status, 404, 'a teacher from another school cannot schedule this lesson');

    assert.equal((await request('/api/teacher/curriculum', teacherA, 'PUT', {
      book_id: bookA, active_unit_id: unitB, teacher_guidance: 'Must reject foreign-book unit'
    })).status, 400, 'teacher cannot select a unit belonging to another book');
    assert.equal((await request('/api/teacher/curriculum', teacherA, 'PUT', {
      book_id: bookA, active_unit_id: unitA, teacher_guidance: 'Valid unit'
    })).status, 200, 'teacher can select a unit belonging to the assigned book');

    await pool.query('UPDATE users SET is_active=false WHERE id=$1', [teacherA.id]);
    assert.equal((await request('/api/me', teacherA)).status, 401, 'disabled account cannot keep using an existing token');
    await pool.query('UPDATE users SET is_active=true WHERE id=$1', [teacherA.id]);
    await pool.query('UPDATE schools SET status=\'suspended\' WHERE id=$1', [schoolA]);
    assert.equal((await request('/api/me', teacherA)).status, 403, 'users cannot access a suspended school');
    await pool.query('UPDATE schools SET status=\'active\' WHERE id=$1', [schoolA]);

    const schoolRecordsBeforeDelete = await pool.query(
      'SELECT (SELECT COUNT(*)::int FROM users WHERE school_id=$1) AS users, (SELECT COUNT(*)::int FROM books WHERE school_id=$1) AS books, (SELECT COUNT(*)::int FROM teacher_lesson_sessions WHERE school_id=$1) AS lessons',
      [schoolA]
    );
    const schoolDeleteAttempt = await pool.query('DELETE FROM schools WHERE id=$1', [schoolA]).catch(error => error);
    assert.equal(schoolDeleteAttempt.code, '23514', 'hard deletion of a school is forbidden; suspension is the supported action');
    const schoolStillExists = await pool.query('SELECT id,status FROM schools WHERE id=$1', [schoolA]);
    assert.equal(schoolStillExists.rowCount, 1, 'school remains after blocked hard-delete');
    const schoolRecordsAfterDelete = await pool.query(
      'SELECT (SELECT COUNT(*)::int FROM users WHERE school_id=$1) AS users, (SELECT COUNT(*)::int FROM books WHERE school_id=$1) AS books, (SELECT COUNT(*)::int FROM teacher_lesson_sessions WHERE school_id=$1) AS lessons',
      [schoolA]
    );
    assert.deepEqual(schoolRecordsAfterDelete.rows, schoolRecordsBeforeDelete.rows,
      'school hard-delete attempt preserves tenant users, books, and lessons');

    const unauthorizedRetirementPreview = await request('/api/schools/' + schoolA + '/retirement-preview', schoolAdminA, 'POST', {});
    assert.equal(unauthorizedRetirementPreview.status, 403,
      'only a platform administrator can inspect a school retirement inventory');
    const retirementPreview = await request('/api/schools/' + schoolA + '/retirement-preview', platformAdmin, 'POST', {});
    assert.equal(retirementPreview.status, 200, 'platform administrator can inspect a read-only school retirement inventory');
    assert.equal(retirementPreview.data.preview_only, true, 'retirement preview is explicitly read-only');
    assert.ok(retirementPreview.data.fingerprint, 'preview includes a fingerprint for a later confirmation flow');
    assert.ok(retirementPreview.data.counts.accounts >= 6, 'preview counts retained school accounts');
    assert.ok(retirementPreview.data.counts.books >= 1, 'preview counts school curriculum');
    assert.ok(retirementPreview.data.counts.lesson_sessions >= 2, 'preview counts lesson sessions');
    assert.ok(retirementPreview.data.counts.assessments >= 1, 'preview counts historical assessment records');
    const schoolAfterRetirementPreview = await pool.query(
      'SELECT name,status FROM schools WHERE id=$1',
      [schoolA]
    );
    assert.equal(schoolAfterRetirementPreview.rows[0].status, 'active',
      'read-only retirement preview does not suspend or otherwise change the school');
    assert.equal(schoolAfterRetirementPreview.rows[0].name.startsWith('Integration School A '), true,
      'read-only retirement preview does not redact the school identity');

    const homeworkA = await request('/api/teacher/lessons/' + lessonA + '/homework', teacherA, 'POST', {
      title: 'Section A homework', instructions: 'Answer the question', status: 'published',
      questions: [{ question_text: 'What is 2 + 2?', question_type: 'text' }]
    });
    assert.equal(homeworkA.status, 201);
    const homeworkB = await request('/api/teacher/lessons/' + lessonB + '/homework', teacherA, 'POST', {
      title: 'Section B homework', status: 'published',
      questions: [{ question_text: 'What is 3 + 3?', question_type: 'text' }]
    });
    assert.equal(homeworkB.status, 201);
    const homeworkC = await request('/api/teacher/lessons/' + lessonC + '/homework', teacherB, 'POST', {
      title: 'School B homework', status: 'published',
      questions: [{ question_text: 'What is 4 + 4?', question_type: 'text' }]
    });
    assert.equal(homeworkC.status, 201);

    const listA = await request('/api/student/homework', studentA);
    assert.equal(listA.status, 200);
    assert.deepEqual(listA.data.map(x => x.id), [homeworkA.data.homework.id]);
    assert.equal((await request('/api/student/homework/' + homeworkB.data.homework.id, studentA)).status, 404);
    assert.equal((await request('/api/student/homework/' + homeworkC.data.homework.id, studentA)).status, 404);

    const detailA = await request('/api/student/homework/' + homeworkA.data.homework.id, studentA);
    assert.equal(detailA.status, 200);
    const submitted = await request('/api/student/homework/' + homeworkA.data.homework.id + '/submit', studentA, 'POST', {
      answers: [{ question_id: detailA.data.questions[0].id, answer_text: '4' }]
    });
    assert.equal(submitted.status, 201);
    const wrongSectionSubmission = (await pool.query(
      "INSERT INTO homework_submissions(homework_id,school_id,student_id,status) VALUES($1,$2,$3,'submitted') RETURNING id",
      [homeworkA.data.homework.id, schoolA, studentB.id]
    )).rows[0].id;
    const foreignSchoolSubmission = (await pool.query(
      "INSERT INTO homework_submissions(homework_id,school_id,student_id,status) VALUES($1,$2,$3,'submitted') RETURNING id",
      [homeworkA.data.homework.id, schoolA, studentC.id]
    )).rows[0].id;
    const mismatchedHomeworkSchoolSubmission = (await pool.query(
      "INSERT INTO homework_submissions(homework_id,school_id,student_id,status) VALUES($1,$2,$3,'submitted') RETURNING id",
      [homeworkB.data.homework.id, schoolB, studentC.id]
    )).rows[0].id;

    const submissions = await request('/api/teacher/homework/' + homeworkA.data.homework.id + '/submissions', teacherA);
    assert.equal(submissions.status, 200);
    assert.equal(submissions.data.length, 1, 'teacher sees only submissions from active students in the homework exact section');
    assert.equal(submissions.data[0].student_id, studentA.id);
    assert.equal((await request('/api/teacher/homework/submissions/' + wrongSectionSubmission + '/review', teacherA, 'POST', {
      score: 90, feedback: 'Wrong section must be blocked'
    })).status, 404, 'teacher cannot grade a submission from another section');
    assert.equal((await request('/api/teacher/homework/submissions/' + foreignSchoolSubmission + '/review', teacherA, 'POST', {
      score: 90, feedback: 'Foreign school must be blocked'
    })).status, 404, 'teacher cannot grade a submission linked to a student from another school');
    assert.equal((await request('/api/teacher/homework/submissions/' + mismatchedHomeworkSchoolSubmission + '/review', teacherA, 'POST', {
      score: 90, feedback: 'Homework school mismatch must be blocked'
    })).status, 404, 'teacher cannot grade a submission whose school differs from its homework');
    const reviewed = await request('/api/teacher/homework/submissions/' + submissions.data[0].submission_id + '/review', teacherA, 'POST', {
      score: 100, feedback: 'Correct'
    });
    assert.equal(reviewed.status, 200);
    const retainedSubmission = await pool.query(
      'SELECT hs.id, hs.score, hs.feedback, COUNT(ha.id)::int AS answer_count FROM homework_submissions hs LEFT JOIN homework_answers ha ON ha.submission_id=hs.id WHERE hs.homework_id=$1 AND hs.student_id=$2 GROUP BY hs.id',
      [homeworkA.data.homework.id, studentA.id]
    );
    assert.equal(retainedSubmission.rowCount, 1, 'student hard-delete protection preserves the homework submission and grade');
    assert.equal(retainedSubmission.rows[0].score, '100.00');
    assert.equal(retainedSubmission.rows[0].answer_count, 1, 'student hard-delete protection preserves submitted answers');
    const homeworkDeleteAttempt = await pool.query('DELETE FROM lesson_homework WHERE id=$1', [homeworkA.data.homework.id]).catch(error => error);
    assert.equal(homeworkDeleteAttempt.code, '23503', 'homework with a student submission cannot be deleted');
    const answeredQuestionDeleteAttempt = await pool.query('DELETE FROM homework_questions WHERE id=$1', [detailA.data.questions[0].id]).catch(error => error);
    assert.equal(answeredQuestionDeleteAttempt.code, '23503', 'a question with a submitted answer cannot be deleted');
    const conversationLesson = (await pool.query('SELECT lesson_id FROM lesson_conversations WHERE id=$1', [sent.data.conversation_id])).rows[0];
    const lessonDeleteAttempt = await pool.query('DELETE FROM teacher_lesson_sessions WHERE id=$1', [conversationLesson.lesson_id]).catch(error => error);
    assert.equal(lessonDeleteAttempt.code, '23503', 'a lesson with conversation or homework history cannot be deleted');
    const retainedAfterParentDeleteAttempts = await pool.query(
      'SELECT hs.id, hs.score, hs.feedback, COUNT(ha.id)::int AS answer_count FROM homework_submissions hs LEFT JOIN homework_answers ha ON ha.submission_id=hs.id WHERE hs.homework_id=$1 AND hs.student_id=$2 GROUP BY hs.id',
      [homeworkA.data.homework.id, studentA.id]
    );
    assert.deepEqual(retainedAfterParentDeleteAttempts.rows, retainedSubmission.rows,
      'blocked parent deletion attempts preserve submission, grade, and answer');
    const overwrite = await request('/api/student/homework/' + homeworkA.data.homework.id + '/submit', studentA, 'POST', {
      answers: [{ question_id: detailA.data.questions[0].id, answer_text: 'Changed answer' }]
    });
    assert.equal(overwrite.status, 409, 'a reviewed submission must not be overwritten');

    const revokeClient = await pool.connect();
    try {
      await revokeClient.query('BEGIN');
      await revokeClient.query(
        "UPDATE teacher_assignment_grades SET status='inactive' WHERE assignment_id=$1 AND book_id=$2 AND grade='Grade 6' AND section='A' AND academic_year='2027-2028'",
        [assignmentA, bookA]
      );
      let submissionSettled = false;
      const racingSubmission = request('/api/student/homework/' + homeworkA.data.homework.id + '/submit', studentA, 'POST', {
        answers: [{ question_id: detailA.data.questions[0].id, answer_text: 'Attempt during revocation' }]
      }).finally(() => { submissionSettled = true; });
      await new Promise(resolve => setTimeout(resolve, 75));
      assert.equal(submissionSettled, false, 'submission waits while the assignment revocation transaction holds its row lock');
      await revokeClient.query('COMMIT');
      const raced = await racingSubmission;
      assert.equal(raced.status, 404, 'submission is denied when assignment revocation wins the row-lock race');
    } catch (e) {
      await revokeClient.query('ROLLBACK').catch(() => {});
      throw e;
    } finally {
      revokeClient.release();
    }
    await pool.query(
      "UPDATE teacher_assignment_grades SET status='active' WHERE assignment_id=$1 AND book_id=$2 AND grade='Grade 6' AND section='A' AND academic_year='2027-2028'",
      [assignmentA, bookA]
    );

    await pool.query("UPDATE teacher_assignment_grades SET status='inactive' WHERE assignment_id=$1 AND book_id=$2 AND grade='Grade 6' AND section='A' AND academic_year='2027-2028'", [assignmentA, bookA]);
    const teacherConversationsAfterRevocation = await request('/api/teacher/conversations', teacherA);
    assert.equal(teacherConversationsAfterRevocation.status, 200);
    assert.equal(teacherConversationsAfterRevocation.data.some(x => x.conversation_id === sent.data.conversation_id), false,
      'teacher conversation list must hide conversations after the exact grade/section assignment is revoked');
    assert.equal((await request('/api/teacher/conversations/' + sent.data.conversation_id + '/messages', teacherA)).status, 404,
      'teacher cannot read conversation messages after assignment revocation');
    assert.equal((await request('/api/teacher/conversations/' + sent.data.conversation_id + '/messages', teacherA, 'POST', {
      message: 'Must be blocked after revocation'
    })).status, 404, 'teacher cannot send conversation messages after assignment revocation');


    assert.equal((await request('/api/teacher/lessons', teacherA)).data.some(x => x.id === lessonA), false,
      'teacher lesson list hides lessons after exact assignment revocation');
    assert.equal((await request('/api/teacher/lessons/' + lessonA, teacherA)).status, 404,
      'teacher cannot read lesson details after assignment revocation');
    assert.equal((await request('/api/teacher/lessons/' + lessonA, teacherA, 'PUT', {
      title: 'Blocked', lesson_title: 'Blocked', status: 'published', content: 'Blocked'
    })).status, 404, 'teacher cannot edit lesson after assignment revocation');
    assert.equal((await request('/api/teacher/lessons/' + lessonA + '/notes', teacherA, 'POST', {
      content: 'Blocked note'
    })).status, 404, 'teacher cannot add notes after assignment revocation');
    assert.equal((await request('/api/teacher/lessons/' + lessonA + '/notes/' + randomUUID(), teacherA, 'DELETE')).status, 404,
      'teacher cannot delete lesson notes after assignment revocation');
    assert.equal((await request('/api/teacher/lessons/' + lessonA + '/schedule', teacherA, 'POST', {
      scheduled_at: new Date(Date.now() + 48 * 60 * 60 * 1000).toISOString()
    })).status, 404, 'teacher cannot schedule lesson after assignment revocation');
    assert.equal((await request('/api/teacher/schedule', teacherA)).data.some(x => x.lesson_id === lessonA), false,
      'teacher schedule hides lessons after assignment revocation');
    const teacherHomeworkAfterRevocation = await request('/api/teacher/homework', teacherA);
    assert.equal(teacherHomeworkAfterRevocation.status, 200);
    assert.equal(teacherHomeworkAfterRevocation.data.some(x => x.id === homeworkA.data.homework.id), false,
      'teacher homework list must hide work after the exact grade/section assignment is revoked');
    assert.equal((await request('/api/teacher/homework/' + homeworkA.data.homework.id + '/submissions', teacherA)).status, 404,
      'teacher cannot read submissions after assignment revocation');
    assert.equal((await request('/api/teacher/homework/submissions/' + submissions.data[0].submission_id + '/review', teacherA, 'POST', {
      score: 90, feedback: 'Must be blocked after revocation'
    })).status, 404, 'teacher cannot change grades after assignment revocation');
    assert.equal((await request('/api/teacher/lessons/' + lessonA + '/homework', teacherA, 'POST', {
      title: 'Must not be created after revocation', status: 'published',
      questions: [{ question_text: 'Unauthorized homework' }]
    })).status, 404, 'teacher cannot create homework after assignment revocation');
    const adminAssignmentsWhileInactive = await request('/api/admin/assignments', schoolAdminA);
    assert.equal(adminAssignmentsWhileInactive.status, 200);
    const inactiveGradeRow = adminAssignmentsWhileInactive.data.find(x => x.grade_link_id && x.grade_status === 'inactive' && x.teacher_id === teacherA.id);
    assert.ok(inactiveGradeRow, 'school admin can still see the inactive assignment to restore it');
    const gradeA = (await pool.query(
      "SELECT id FROM teacher_assignment_grades WHERE assignment_id=$1 AND book_id=$2 AND grade='Grade 6' AND section='A' AND academic_year='2027-2028'",
      [assignmentA, bookA]
    )).rows[0].id;
    const gradeB = (await pool.query(
      "SELECT id FROM teacher_assignment_grades WHERE assignment_id=$1 AND book_id=$2 AND grade='Grade 6' AND section='A'",
      [assignmentB, bookB]
    )).rows[0].id;
    assert.equal((await request('/api/admin/assignments/' + assignmentB + '/grades/' + gradeB + '/reactivate', schoolAdminA, 'POST')).status, 404,
      'school admin cannot reactivate an assignment from another school');
    assert.equal((await request('/api/admin/assignments/' + assignmentA + '/grades/' + gradeA + '/reactivate', teacherA, 'POST')).status, 403,
      'teacher cannot reactivate grade assignments');
    const reactivated = await request('/api/admin/assignments/' + assignmentA + '/grades/' + gradeA + '/reactivate', schoolAdminA, 'POST');
    assert.equal(reactivated.status, 200, 'school admin can reactivate the exact grade/section assignment');
    const teacherAssignmentsAfterRestore = await request('/api/teacher/assignments', teacherA);
    assert.equal(teacherAssignmentsAfterRestore.status, 200);
    assert.ok(teacherAssignmentsAfterRestore.data.some(x => x.assignment_id === assignmentA && x.grade === 'Grade 6' && x.section === 'A'),
      'reactivated assignment becomes available to its teacher again');
    const studentLessonsAfterRestore = await request('/api/student/lessons', studentA);
    assert.equal(studentLessonsAfterRestore.status, 200);
    assert.ok(studentLessonsAfterRestore.data.some(x => x.id === lessonA),
      'students in the exact section regain access after reactivation');
    assert.equal((await request('/api/student/lessons', studentB)).data.some(x => x.id === lessonA), false,
      'reactivation does not grant the lesson to another section');
    const adminAssignments = await request('/api/admin/assignments', schoolAdminA);
    assert.equal(adminAssignments.status, 200);
    assert.equal(adminAssignments.data.find(x => x.grade_link_id === gradeA).grade_status, 'active',
      'admin assignment list reflects the restored active state');

    // Published assessment eligibility is computed from current enrollment.
    // Existing attempts/results remain available as history after enrollment changes.
    const audienceStudent = await addUser(schoolA, 'Dynamic Roster Student ' + randomUUID(), 'student', 'Legacy Grade', 'Legacy Section');
    await pool.query(
      "INSERT INTO enrollments(school_id,student_id,grade,section,academic_year,status,stage_name) VALUES($1,$2,'Legacy Grade','Legacy Section','2027-2028','active','Legacy Stage')",
      [schoolA, audienceStudent.id]
    );
    const audienceOnlineAssessment = (await pool.query(
      "INSERT INTO assessments(school_id,academic_year,teacher_id,assignment_id,book_id,grade,section,assessment_type,title,delivery_mode,max_score,status) VALUES($1,'2027-2028',$2,$3,$4,'Legacy Grade','Legacy Section','monthly','Dynamic roster online test','both',10,'published') RETURNING id",
      [schoolA, teacherA.id, assignmentA, bookA]
    )).rows[0].id;
    const audiencePaperAssessment = (await pool.query(
      "INSERT INTO assessments(school_id,academic_year,teacher_id,assignment_id,book_id,grade,section,assessment_type,title,delivery_mode,max_score,status) VALUES($1,'2027-2028',$2,$3,$4,'Legacy Grade','Legacy Section','midterm','Dynamic roster paper test','paper',20,'published') RETURNING id",
      [schoolA, teacherA.id, assignmentA, bookA]
    )).rows[0].id;
    const currentRoster = await pool.query(
      'SELECT grade_snapshot,section_snapshot,stage_name_snapshot FROM assessment_audience WHERE assessment_id=$1 AND student_id=$2',
      [audienceOnlineAssessment, audienceStudent.id]
    );
    assert.deepEqual(
      [currentRoster.rows[0]?.grade_snapshot,currentRoster.rows[0]?.section_snapshot,currentRoster.rows[0]?.stage_name_snapshot],
      ['Legacy Grade','Legacy Section','Legacy Stage'],
      'the computed roster reflects the live matching enrollment'
    );
    await pool.query(
      "INSERT INTO assessment_questions(assessment_id,question_text,question_type,options,correct_answer,points,position) VALUES($1,'One plus one?','multiple_choice',jsonb_build_array('2','3'),'2',10,1)",
      [audienceOnlineAssessment]
    );
    await pool.query(
      "UPDATE enrollments SET grade='الوحدة الدراسية',section=NULL,stage_name='ملحق دراسي' WHERE school_id=$1 AND student_id=$2 AND academic_year='2027-2028'",
      [schoolA, audienceStudent.id]
    );
    const rosterAfterChange = await pool.query(
      'SELECT count(*)::int AS count FROM assessment_audience WHERE assessment_id=$1 AND student_id=$2',
      [audienceOnlineAssessment, audienceStudent.id]
    );
    assert.equal(rosterAfterChange.rows[0].count, 0,
      'changing the current enrollment removes eligibility without a saved audience snapshot');
    assert.equal((await request('/api/student/assessments', audienceStudent)).data.some(x => x.id === audienceOnlineAssessment), false,
      'a student outside the current matching enrollment cannot see a new published assessment');
    assert.equal((await request('/api/student/assessments/' + audienceOnlineAssessment, audienceStudent)).status, 404,
      'a student outside the current matching enrollment cannot open a new published assessment');
    assert.equal((await request('/api/student/assessments/' + audienceOnlineAssessment + '/start', audienceStudent, 'POST')).status, 404,
      'a student outside the current matching enrollment cannot start a new attempt');
    assert.equal((await request('/api/student/assessments/' + audienceOnlineAssessment, studentB)).status, 404,
      'a student outside the assessment school cannot open the assessment');

    const historicalAttempt = (await pool.query(
      "INSERT INTO assessment_attempts(assessment_id,school_id,academic_year,student_id,attempt_number,status,submitted_at) VALUES($1,$2,'2027-2028',$3,1,'submitted',now()) RETURNING id",
      [audienceOnlineAssessment, schoolA, audienceStudent.id]
    )).rows[0].id;
    await pool.query(
      "INSERT INTO assessment_results(assessment_id,school_id,academic_year,student_id,attempt_id,result_source,score,max_score,recorded_by,teacher_approved,teacher_approved_by,teacher_approved_at) VALUES($1,$2,'2027-2028',$3,$4,'online',10,10,$5,true,$5,now())",
      [audienceOnlineAssessment, schoolA, audienceStudent.id, historicalAttempt, teacherA.id]
    );
    await pool.query("UPDATE assessments SET status='closed' WHERE id=$1", [audienceOnlineAssessment]);
    const historicalRoster = await pool.query(
      'SELECT student_id FROM assessment_audience WHERE assessment_id=$1 AND student_id=$2',
      [audienceOnlineAssessment, audienceStudent.id]
    );
    assert.equal(historicalRoster.rowCount, 1,
      'existing results and attempts remain visible through the computed historical view');
    assert.equal((await request('/api/student/assessments/' + audienceOnlineAssessment, audienceStudent)).status, 200,
      'the student can still review a historical closed assessment');
    assert.equal((await request('/api/student/assessments/' + audienceOnlineAssessment + '/start', audienceStudent, 'POST')).status, 404,
      'historical access does not grant permission to start another attempt');
    const audienceAttemptsList = await request('/api/teacher/assessments/' + audienceOnlineAssessment + '/attempts', teacherA);
    assert.equal(audienceAttemptsList.status, 200);
    assert.deepEqual(audienceAttemptsList.data.map(x => x.student_id), [audienceStudent.id],
      'teacher attempt history remains available after enrollment changes');
    const audienceTeacherResults = await request('/api/teacher/assessments/' + audienceOnlineAssessment + '/results', teacherA);
    assert.equal(audienceTeacherResults.status, 200);
    assert.ok(audienceTeacherResults.data.students.some(x => x.student_id === audienceStudent.id),
      'teacher result history remains available after enrollment changes');
    assert.equal((await request('/api/teacher/assessments/' + audiencePaperAssessment + '/paper-results', teacherA, 'POST', {
      results: [{ student_id: audienceStudent.id, score: 18, feedback: 'Not currently enrolled' }]
    })).status, 404, 'paper results cannot be entered for a student outside the current matching enrollment');
    const audienceReport = await request('/api/admin/assessments/' + audienceOnlineAssessment + '/report', schoolAdminA);
    assert.equal(audienceReport.status, 200);
    assert.equal(audienceReport.data.students.some(x => x.student_id === audienceStudent.id), true,
      'administration retains access to historical assessment results');
    const audienceAnnual = await request('/api/admin/annual-grade-report?academic_year=2027-2028&grade=Legacy%20Grade&section=Legacy%20Section', schoolAdminA);
    assert.equal(audienceAnnual.status, 200);
    assert.equal(audienceAnnual.data.rows.some(x => x.student_id === audienceStudent.id && x.monthly_exam_count === 1),
      true, 'annual reports preserve results under the assessment academic year and class');
    assert.equal((await request('/api/student/assessment-results', audienceStudent)).data.some(x => x.academic_year === '2027-2028'),
      true, 'the student can still review an approved historical result');
    const audienceExcelResponse = await fetch(base + '/api/admin/export/students.xlsx?academic_year=2027-2028', {
      headers: { authorization: 'Bearer ' + token(schoolAdminA) }
    });
    assert.equal(audienceExcelResponse.status, 200, 'school admin can export historical assessment results');
    const audienceExcelBytes = Buffer.from(await audienceExcelResponse.arrayBuffer());
    const firstSheetNameLength = audienceExcelBytes.readUInt16LE(26);
    const firstSheetExtraLength = audienceExcelBytes.readUInt16LE(28);
    const firstSheetDataStart = 30 + firstSheetNameLength + firstSheetExtraLength;
    const firstSheetDataLength = audienceExcelBytes.readUInt32LE(22);
    const firstSheetXml = audienceExcelBytes.subarray(firstSheetDataStart, firstSheetDataStart + firstSheetDataLength).toString('utf8');
    const audienceStudentName = (await pool.query('SELECT full_name FROM users WHERE id=$1', [audienceStudent.id])).rows[0].full_name;
    assert.ok(firstSheetXml.includes(audienceStudentName), 'Excel current roster includes the converted enrollment');
    assert.ok(firstSheetXml.includes('الوحدة الدراسية'), 'Excel roster shows the current enrollment grade');
    assert.ok(!firstSheetXml.includes('Legacy Grade'), 'Excel roster does not reintroduce the old class as a current enrollment');
    assert.equal(firstSheetXml.split(audienceStudentName).length - 1, 1, 'Excel current roster lists the student only once');
    assert.ok(audienceExcelBytes.toString('utf8').includes('Legacy Grade'), 'historical assessment worksheets retain the assessment class');
    const retirementLessonFixture = (await pool.query(
      "INSERT INTO teacher_lesson_sessions(school_id,teacher_id,assignment_id,grade,section,book_id,title,lesson_title,status,academic_year) VALUES($1,$2,$3,'Grade 6','A',$4,'Retirement fixture','Disposable lesson','draft','2026-2027') RETURNING id",
      [schoolA, teacherA.id, assignmentA, bookA]
    )).rows[0].id;
    await pool.query(
      "INSERT INTO lesson_homework(school_id,lesson_id,assignment_id,teacher_id,title,status) VALUES($1,$2,$3,$4,'Disposable retirement homework','draft')",
      [schoolA, retirementLessonFixture, assignmentA, teacherA.id]
    );
    // Hold the same school-row and school-owned enrollment-row locks used by
    // retirement on connection A. A real concurrent write for school B on
    // connection B must complete while those locks are still held.
    const retirementLockConnection = await pool.connect();
    const otherSchoolWriteConnection = await pool.connect();
    try {
      await retirementLockConnection.query('BEGIN');
      await retirementLockConnection.query('SELECT id FROM schools WHERE id=$1 FOR UPDATE', [schoolA]);
      await retirementLockConnection.query(
        'SELECT ctid FROM enrollments WHERE school_id=$1 FOR UPDATE',
        [schoolA]
      );
      const concurrentWrite = otherSchoolWriteConnection.query(
        "INSERT INTO enrollments(school_id,student_id,grade,section,academic_year,status) VALUES($1,$2,'Concurrent Lock Probe','B','2098-2099','completed')",
        [schoolB, studentB.id]
      );
      const writeOutcome = await Promise.race([
        concurrentWrite.then(() => 'completed'),
        new Promise(resolve => setTimeout(() => resolve('blocked'), 2000))
      ]);
      assert.equal(writeOutcome, 'completed',
        'a concurrent write to another school completes while retirement holds school-scoped row locks');
      await retirementLockConnection.query('ROLLBACK');
      await otherSchoolWriteConnection.query(
        "DELETE FROM enrollments WHERE school_id=$1 AND student_id=$2 AND academic_year='2098-2099' AND grade='Concurrent Lock Probe'",
        [schoolB, studentB.id]
      );
    } catch (error) {
      await retirementLockConnection.query('ROLLBACK').catch(() => {});
      await otherSchoolWriteConnection.query(
        "DELETE FROM enrollments WHERE school_id=$1 AND student_id=$2 AND academic_year='2098-2099' AND grade='Concurrent Lock Probe'",
        [schoolB, studentB.id]
      ).catch(() => {});
      throw error;
    } finally {
      retirementLockConnection.release();
      otherSchoolWriteConnection.release();
    }
    const retirementPreviewBeforeExecute = await request('/api/schools/' + schoolA + '/retirement-preview', platformAdmin, 'POST', {});
    assert.equal(retirementPreviewBeforeExecute.status, 200);
    assert.ok(retirementPreviewBeforeExecute.data.counts.removable_homework >= 1,
      'preview identifies homework without submissions as removable');
    const expectedRemovableLessons = await pool.query(
      `SELECT COUNT(*)::int AS count FROM teacher_lesson_sessions ls
       WHERE ls.school_id=$1
       AND NOT EXISTS(SELECT 1 FROM lesson_conversations c WHERE c.lesson_id=ls.id)
       AND NOT EXISTS(SELECT 1 FROM lesson_homework h JOIN homework_submissions hs ON hs.homework_id=h.id WHERE h.lesson_id=ls.id)
       AND NOT EXISTS(SELECT 1 FROM teacher_lesson_notes n WHERE n.session_id=ls.id)
       AND NOT EXISTS(SELECT 1 FROM whiteboard_pages wp WHERE wp.session_id=ls.id)`,
      [schoolA]
    );
    assert.equal(retirementPreviewBeforeExecute.data.counts.removable_lessons, expectedRemovableLessons.rows[0].count,
      'preview excludes lessons with teacher notes or whiteboard pages from removable lessons');
    assert.ok(retirementPreviewBeforeExecute.data.counts.lesson_notes >= 1,
      'preview inventories teacher lesson notes');
    assert.ok(retirementPreviewBeforeExecute.data.counts.whiteboard_pages >= 1,
      'preview inventories whiteboard pages');
    const unauthorizedRetirementExecute = await request('/api/schools/' + schoolA + '/retirement-execute', schoolAdminA, 'POST', {
      fingerprint: retirementPreviewBeforeExecute.data.fingerprint,
      confirm_school_name: retirementPreviewBeforeExecute.data.name
    });
    assert.equal(unauthorizedRetirementExecute.status, 403,
      'only platform administrators can execute school content retirement');
    const fingerprintFixture = (await pool.query(
      'SELECT id,stage_name FROM enrollments WHERE school_id=$1 ORDER BY id LIMIT 1',
      [schoolA]
    )).rows[0];
    assert.ok(fingerprintFixture, 'school has an enrollment row for snapshot fingerprint testing');
    await pool.query(
      "UPDATE enrollments SET stage_name=COALESCE(stage_name,'') || ' changed' WHERE id=$1",
      [fingerprintFixture.id]
    );
    const sameCountChangedDataExecute = await request('/api/schools/' + schoolA + '/retirement-execute', platformAdmin, 'POST', {
      fingerprint: retirementPreviewBeforeExecute.data.fingerprint,
      confirm_school_name: retirementPreviewBeforeExecute.data.name
    });
    assert.equal(sameCountChangedDataExecute.status, 409,
      'retirement rejects same-count content changes after the preview snapshot');
    await pool.query('UPDATE enrollments SET stage_name=$2 WHERE id=$1',
      [fingerprintFixture.id, fingerprintFixture.stage_name]);
    const staleRetirementExecute = await request('/api/schools/' + schoolA + '/retirement-execute', platformAdmin, 'POST', {
      fingerprint: 'stale-fingerprint',
      confirm_school_name: retirementPreviewBeforeExecute.data.name
    });
    assert.equal(staleRetirementExecute.status, 409,
      'retirement refuses to run when data changed after preview');
    const wrongNameRetirementExecute = await request('/api/schools/' + schoolA + '/retirement-execute', platformAdmin, 'POST', {
      fingerprint: retirementPreviewBeforeExecute.data.fingerprint,
      confirm_school_name: 'Not the school name'
    });
    assert.equal(wrongNameRetirementExecute.status, 400,
      'retirement requires exact school-name confirmation');
    const retirementPreviewFinal = await request('/api/schools/' + schoolA + '/retirement-preview', platformAdmin, 'POST', {});
    const schoolBBeforeRetirement = await pool.query(
      'SELECT s.status,(SELECT COUNT(*)::int FROM users u WHERE u.school_id=s.id) AS accounts,(SELECT COUNT(*)::int FROM users u WHERE u.school_id=s.id AND u.is_active=true) AS active_accounts FROM schools s WHERE s.id=$1',
      [schoolB]
    );
    const retirementExecute = await request('/api/schools/' + schoolA + '/retirement-execute', platformAdmin, 'POST', {
      fingerprint: retirementPreviewFinal.data.fingerprint,
      confirm_school_name: retirementPreviewFinal.data.name
    });
    assert.equal(retirementExecute.status, 200, 'confirmed school content retirement succeeds transactionally');
    assert.equal(retirementExecute.data.school_and_accounts_preserved, true,
      'retirement preserves the school row and account rows');
    assert.equal(retirementExecute.data.status, 'suspended', 'retirement suspends the school');
    assert.ok(retirementExecute.data.removed.homework_without_submissions >= 1,
      'retirement removes homework that has no student submissions');
    assert.ok(retirementExecute.data.removed.lessons_without_history >= 1,
      'retirement removes lessons without protected conversation or submitted-homework history');
    assert.ok(retirementExecute.data.retained.accounts_retained >= 6,
      'retirement retains all school accounts');
    assert.ok(retirementExecute.data.retained.assessments_retained >= 1,
      'retirement retains assessments');
    assert.ok(retirementExecute.data.retained.attempts_retained >= 1,
      'retirement retains assessment attempts');
    assert.ok(retirementExecute.data.retained.results_retained >= 1,
      'retirement retains assessment results');
    assert.equal(retirementExecute.data.retained.assessment_audience_retained, undefined,
      'retirement does not count or retain a persisted audience snapshot table');
    const dynamicHistoryAfterRetirement = await pool.query(
      'SELECT count(*)::int AS count FROM assessment_audience WHERE school_id=$1',
      [schoolA]
    );
    assert.ok(dynamicHistoryAfterRetirement.rows[0].count >= 1,
      'historical result and attempt rows still populate the read-only computed view');
    assert.ok(retirementExecute.data.retained.lesson_notes_retained >= 1,
      'retirement reports retained teacher lesson notes');
    assert.ok(retirementExecute.data.retained.whiteboard_pages_retained >= 1,
      'retirement reports retained whiteboard pages');
    const protectedLessonRows = await pool.query(
      `SELECT ls.id,COUNT(DISTINCT n.id)::int AS note_count,COUNT(DISTINCT wp.id)::int AS page_count
       FROM teacher_lesson_sessions ls
       LEFT JOIN teacher_lesson_notes n ON n.session_id=ls.id
       LEFT JOIN whiteboard_pages wp ON wp.session_id=ls.id
       WHERE ls.id=ANY($1::uuid[])
       GROUP BY ls.id`,
      [[lessonWithNote, lessonWithWhiteboard]]
    );
    assert.equal(protectedLessonRows.rowCount, 2,
      'retirement preserves both lesson sessions that contain protected lesson content');
    assert.equal(protectedLessonRows.rows.find(x => x.id === lessonWithNote)?.note_count, 1,
      'retirement preserves the teacher note and its lesson session');
    assert.equal(protectedLessonRows.rows.find(x => x.id === lessonWithWhiteboard)?.page_count, 1,
      'retirement preserves the whiteboard page and its lesson session');
    const schoolAAfterRetirement = await pool.query(
      'SELECT s.status,(SELECT COUNT(*)::int FROM users u WHERE u.school_id=s.id) AS accounts,(SELECT COUNT(*)::int FROM users u WHERE u.school_id=s.id AND u.is_active=true) AS active_accounts FROM schools s WHERE s.id=$1',
      [schoolA]
    );
    assert.deepEqual(schoolAAfterRetirement.rows[0], {status:'suspended',accounts:retirementPreviewFinal.data.counts.accounts,active_accounts:0},
      'retirement suspends the school and disables, but does not delete, all its accounts');
    const schoolBAfterRetirement = await pool.query(
      'SELECT s.status,(SELECT COUNT(*)::int FROM users u WHERE u.school_id=s.id) AS accounts,(SELECT COUNT(*)::int FROM users u WHERE u.school_id=s.id AND u.is_active=true) AS active_accounts FROM schools s WHERE s.id=$1',
      [schoolB]
    );
    assert.deepEqual(schoolBAfterRetirement.rows, schoolBBeforeRetirement.rows,
      'retirement does not change another school or its accounts');
  } finally {
    if (enrollmentFailureTrigger && enrollmentFailureFunction) {
      await pool.query(`DROP TRIGGER IF EXISTS ${enrollmentFailureTrigger} ON enrollments`).catch(() => {});
      await pool.query(`DROP FUNCTION IF EXISTS ${enrollmentFailureFunction}()`).catch(() => {});
    }
    for (const schoolId of createdSchoolIds) {
      await pool.query('DELETE FROM schools WHERE id=$1', [schoolId]).catch(() => {});
    }
    await pool.end();
  }
});
