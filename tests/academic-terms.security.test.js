import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const [server, schema] = await Promise.all([
  readFile(new URL('../src/server.js', import.meta.url), 'utf8'),
  readFile(new URL('../src/schema.js', import.meta.url), 'utf8')
]);

function route(method, path) {
  const lines = server.split('\n');
  const start = lines.findIndex((value) => value.includes("app." + method + "('" + path + "'"));
  assert.notEqual(start, -1, 'route not found: ' + method + ' ' + path);
  let end = start + 1;
  while (end < lines.length && !/^app\./.test(lines[end].trim()) && !/^const port\b/.test(lines[end].trim())) end++;
  return lines.slice(start, end).join('\n');
}

test('academic terms are school and year scoped and have controlled lifecycle permissions', () => {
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
});

test('academic term templates are centrally managed by super admins and only active templates are selectable by schools', () => {
  assert.match(schema, /CREATE TABLE IF NOT EXISTS academic_term_templates/);
  assert.match(schema, /uq_academic_term_templates_name_ci/);
  const list = route('get', '/api/super-admin/academic-term-templates');
  const create = route('post', '/api/super-admin/academic-term-templates');
  const update = route('patch', '/api/super-admin/academic-term-templates/:id');
  const schoolTemplates = route('get', '/api/admin/academic-terms/templates');
  const schoolCreate = route('post', '/api/admin/academic-terms');
  assert.match(list, /allow\('super_admin'\)/);
  assert.match(create, /allow\('super_admin'\)/);
  assert.match(update, /allow\('super_admin'\)/);
  assert.match(update, /SET CONSTRAINTS uq_academic_term_templates_order DEFERRED/);
  assert.match(update, /ORDER BY id FOR UPDATE/);
  assert.match(update, /term_order=\$1.*WHERE id=\$2/);
  assert.match(schema, /UNIQUE\(term_order\) DEFERRABLE INITIALLY IMMEDIATE/);
  assert.match(schoolTemplates, /is_active=true/);
  assert.match(schoolCreate, /academic_term_template_not_available/);
 });
 
test('new lessons and assessments require an open term and closed lessons are read-only', () => {
  const createLesson = route('post', '/api/teacher/lessons');
  assert.match(createLesson, /academic_term_id/);
  assert.match(createLesson, /at\.status='open'/);
  const saveLesson = route('put', '/api/teacher/lessons/:id');
  assert.match(saveLesson, /academic_term_closed/);
  const createAssessment = route('post', '/api/teacher/assessments');
  assert.match(createAssessment, /academic_term_id/);
  assert.match(createAssessment, /academic_term_not_open_or_not_in_year/);
});
