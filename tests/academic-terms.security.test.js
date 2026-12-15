import test from 'node:test';
import { randomUUID } from 'node:crypto';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const [server, schema] = await Promise.all([
  readFile(new URL('../src/server.js', import.meta.url), 'utf8'),
  readFile(new URL('../src/schema.js', import.meta.url), 'utf8')
]);

function route(method, path) {
  const lines = server.split('\n');
  const start = lines.findIndex((value) => value.includes(`app.${method}('${path}'`));
  assert.notEqual(start, -1, `route not found: ${method} ${path}`);
  let end = start + 1;
  while (end < lines.length && !/^app\./.test(lines[end].trim()) && !/^const port\b/.test(lines[end].trim())) end++;
  return lines.slice(start, end).join('\n');
}

test('teacher homework operations require the exact active assignment and section', () => {
  for (const [method, path] of [
    ['get', '/api/teacher/homework'],
    ['post', '/api/teacher/lessons/:id/homework'],
    ['get', '/api/teacher/homework/:id/submissions'],
    ['post', '/api/teacher/homework/submissions/:id/review']
  ]) {
    const line = route(method, path);
    assert.match(line, /auth,allow\('teacher'\)/);
    for (const condition of [
      "ta.status='active'",
      "ag.status='active'",
      path === '/api/teacher/lessons/:id/homework' ? 'ta.school_id=s.school_id' : 'ta.school_id=h.school_id',
      path === '/api/teacher/lessons/:id/homework' ? 'ta.teacher_id=s.teacher_id' : 'ta.teacher_id=h.teacher_id',
      'ag.section IS NOT DISTINCT FROM s.section',
      'ag.grade=s.grade',
      'ag.book_id=s.book_id'
    ]) assert.ok(line.includes(condition), `active assignment scope missing in ${method.toUpperCase()} ${path}: ${condition}`);
  }
});


test('teacher lesson, schedule and homework operations are restricted to the school current academic year', () => {
  const currentYearJoin = 'JOIN school_academic_year_settings ay ON ay.school_id=s.school_id AND ay.academic_year=s.academic_year';
  for (const [method, path] of [
    ['get', '/api/teacher/lessons/:id'],
    ['put', '/api/teacher/lessons/:id'],
    ['post', '/api/teacher/lessons/:id/notes'],
    ['post', '/api/teacher/lessons/:id/schedule'],
    ['get', '/api/teacher/schedule'],
    ['get', '/api/teacher/homework'],
    ['post', '/api/teacher/lessons/:id/homework'],
    ['get', '/api/teacher/homework/:id/submissions'],
    ['post', '/api/teacher/homework/submissions/:id/review']
  ]) {
    const line = route(method, path);
    assert.ok(line.includes(currentYearJoin), `current academic year scope missing in ${method.toUpperCase()} ${path}`);
  }
  const deleteNote = route('delete', '/api/teacher/lessons/:id/notes/:noteId');
  assert.ok(deleteNote.includes('EXISTS(SELECT 1 FROM school_academic_year_settings ay WHERE ay.school_id=s.school_id AND ay.academic_year=s.academic_year)'),
    'teacher cannot delete notes from lessons in a previous academic year');
});


test('teacher curriculum updates require a current-year assignment', () => {
  const currentYearJoin = 'JOIN school_academic_year_settings ay ON ay.school_id=ta.school_id AND ay.academic_year=ag.academic_year';
  assert.ok(route('put', '/api/teacher/curriculum').includes(currentYearJoin));
});

test('teacher unit creation is disabled while legacy units remain readable', () => {
  const line = route('post', '/api/teacher/assignments/:id/units');
  assert.match(line, /auth,allow\('teacher'\)/);
  assert.match(line, /res\.status\(410\)/);
  assert.match(line, /units_are_legacy_read_only/);
});

test('legacy AI endpoints and school-admin unit mutation routes stay disabled', () => {
  for (const path of [
    '/api/student/chat',
    '/api/teacher/assistant',
    '/api/teacher/questions',
    '/api/student/questions'
  ]) assert.equal(server.includes(`'${path}'`), false, `legacy route remains: ${path}`);

  for (const method of ['post', 'put', 'delete']) {
    assert.equal(server.includes(`app.${method}('/api/books/:id/units'`), false);
    assert.equal(server.includes(`app.${method}('/api/books/:id/units/:unitId'`), false);
  }
});

test('teachers can no longer create standalone units', () => {
  const line = route('post', '/api/teacher/assignments/:id/units');
  assert.match(line, /res\.status\(410\)/);
});

test('student lesson reads require active enrollment and active exact assignment', () => {
  for (const path of ['/api/student/lessons', '/api/student/lessons/:id']) {
    const line = route('get', path);
    for (const condition of [
      'en.status=\'active\'',
      'en.section IS NOT DISTINCT FROM s.section',
      "ag.status='active'",
      "ta.status='active'",
      'ta.school_id=s.school_id',
      's.status=\'published\''
    ]) assert.ok(line.includes(condition), `student lesson scope missing in ${path}: ${condition}`);
  }
});

test('student message history is blocked when class assignment is inactive', () => {
  const line = route('get', '/api/student/lessons/:id/messages');
  assert.match(line, /auth,allow\('student'\)/);
  for (const condition of [
    'en.status=\'active\'',
    "ag.status='active'",
    "ta.status='active'",
    'ta.school_id=s.school_id',
    'c.student_id=$2',
    'c.school_id=$3'
  ]) assert.ok(line.includes(condition), `message history scope missing: ${condition}`);
});

test('student homework list, detail and submit are scoped to the active assigned section', () => {
  for (const path of ['/api/student/homework', '/api/student/homework/:id', '/api/student/homework/:id/submit']) {
    const method = path.endsWith('/submit') ? 'post' : 'get';
    const line = route(method, path);
    for (const condition of [
      "ag.status='active'",
      "ta.status='active'",
      'ta.school_id=s.school_id',
      'en.status=\'active\'',
      's.section IS NOT DISTINCT FROM su.section'
    ]) assert.ok(line.includes(condition), `homework scope missing in ${path}: ${condition}`);
  }
});

test('a reviewed homework submission cannot be overwritten by another student submission', () => {
  const line = route('post', '/api/student/homework/:id/submit');
  assert.ok(line.includes("WHERE homework_submissions.status<>'reviewed'"));
  assert.ok(line.includes("homework_already_reviewed"));
});

test('teacher homework review is limited to the owning school, teacher, and active student enrollment', () => {
  const line = route('post', '/api/teacher/homework/submissions/:id/review');
  assert.match(line, /auth,allow\('teacher'\)/);
  for (const condition of [
    'hs.homework_id=h.id',
    'hs.school_id=h.school_id',
    'h.school_id=$5',
    'h.teacher_id=$3',
    "student.role='student'",
    'student.is_active=true',
    'en.school_id=h.school_id',
    'en.grade=s.grade',
    'en.section IS NOT DISTINCT FROM s.section',
    "en.status='active'"
  ]) assert.ok(line.includes(condition), `grade review student scope missing: ${condition}`);
});

test('teacher submission reads enforce active assignment and exact active student enrollment in the data query', () => {
  const line = route('get', '/api/teacher/homework/:id/submissions');
  for (const condition of [
    'h.school_id=hs.school_id',
    "u.role='student'",
    'u.is_active=true',
    'en.school_id=hs.school_id',
    'en.student_id=hs.student_id',
    'en.grade=s.grade',
    'en.section IS NOT DISTINCT FROM s.section',
    "en.status='active'",
    "ta.status='active'",
    "ag.status='active'",
    'ag.book_id=s.book_id'
  ]) assert.ok(line.includes(condition), `submission read scope missing: ${condition}`);
});
 
test('homework creation locks active assignment rows inside the insert transaction', () => {
  const line = route('post', '/api/teacher/lessons/:id/homework');
  assert.ok(line.includes("BEGIN"));
  assert.ok(line.includes("FOR SHARE OF ta,ag"));
  assert.ok(line.indexOf('BEGIN') < line.indexOf('FOR SHARE OF ta,ag'));
  assert.ok(line.indexOf('FOR SHARE OF ta,ag') < line.indexOf('INSERT INTO lesson_homework'));
});


test('legacy books receive an unambiguous school owner before the not-null migration', () => {
  assert.ok(schema.includes('FROM teacher_book_assignments'));
  assert.ok(schema.includes('HAVING COUNT(DISTINCT school_id) = 1'));
  assert.ok(schema.includes('b.created_by = u.id'));
  assert.ok(schema.includes('School ownership migration stopped'));
  assert.ok(schema.indexOf('School ownership migration stopped') < schema.indexOf('ALTER TABLE books ALTER COLUMN school_id SET NOT NULL'));
});

test('database schema preserves school, lesson, homework and submission ownership constraints', () => {
  for (const table of [
    'lesson_conversations',
    'lesson_messages',
    'lesson_schedule',
    'lesson_homework',
    'homework_questions',
    'homework_submissions',
    'homework_answers'
  ]) assert.ok(schema.includes(`CREATE TABLE IF NOT EXISTS ${table}`), `missing table: ${table}`);
  assert.ok(schema.includes('UNIQUE(homework_id,student_id)'));
  assert.ok(schema.includes('UNIQUE(submission_id,question_id)'));
  assert.ok(schema.includes('school_id uuid NOT NULL REFERENCES schools(id)'));
});


test('assessment audience is a computed view, never a stored snapshot table or publication trigger', () => {
  assert.match(schema, /CREATE OR REPLACE VIEW assessment_audience AS/);
  assert.doesNotMatch(schema, /CREATE TABLE IF NOT EXISTS assessment_audience/);
  assert.match(schema, /DROP COLUMN IF EXISTS audience_locked_at/);
  assert.doesNotMatch(schema, /CREATE OR REPLACE FUNCTION snapshot_assessment_audience|CREATE TRIGGER trg_snapshot_assessment_audience/);
  assert.match(schema, /JOIN enrollments en/);
  assert.match(schema, /JOIN assessment_results z/);
  assert.match(schema, /JOIN assessment_attempts t/);
});

test('historical assessment viewing is preserved while new attempts require current enrollment', () => {
  for (const path of ['/api/student/assessments', '/api/student/assessments/:id']) {
    const line = route('get', path);
    assert.match(line, /JOIN assessment_audience aa/);
  }
  const start = route('post', '/api/student/assessments/:id/start');
  assert.match(start, /JOIN enrollments en/);
  for (const condition of [
    "en.status='active'",
    'en.academic_year=a.academic_year',
    'en.grade=a.grade',
    'en.section IS NOT DISTINCT FROM a.section'
  ]) assert.ok(start.includes(condition), 'current enrollment eligibility missing for new attempt: ' + condition);
});
test('assessment result and attempt writes remain intact and independent of audience persistence', () => {
  assert.match(server, /INSERT INTO assessment_results/);
  assert.match(server, /INSERT INTO assessment_attempts/);
  assert.match(server, /UPDATE assessment_attempts SET/);
  assert.match(server, /assessment_results z/);
});


test('academic terms are school and year scoped, manually closed, and required for new teaching work', () => {
  assert.match(schema, /CREATE TABLE IF NOT EXISTS school_academic_terms/);
  assert.match(schema, /UNIQUE\(id,school_id,academic_year\)/);
  assert.match(schema, /FOREIGN KEY\(academic_term_id,school_id,academic_year\)/);
  const list = route('get', '/api/admin/academic-terms');
  const create = route('post', '/api/admin/academic-terms');
  const close = route('patch', '/api/admin/academic-terms/:id/close');
  const reopen = route('patch', '/api/admin/academic-terms/:id/reopen');
  assert.match(list, /t\.school_id=\$1 AND t\.academic_year=\$2/);
  assert.match(create, /allow\('school_admin'\)/);
  assert.match(close, /allow\('school_admin'\)/);
  assert.match(reopen, /allow\('super_admin'\)/);
  const createLesson = route('post', '/api/teacher/lessons');
  assert.match(createLesson, /academic_term_id/);
  assert.match(createLesson, /at\.status='open'/);
  const saveLesson = route('put', '/api/teacher/lessons/:id');
  assert.match(saveLesson, /academic_term_closed/);
  const createAssessment = route('post', '/api/teacher/assessments');
  assert.match(createAssessment, /academic_term_id/);
  assert.match(createAssessment, /academic_term_not_open_or_not_in_year/);
});
