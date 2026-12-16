import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

const [lab, schema, classroom, server] = await Promise.all([
  readFile(new URL('../src/science-lab.js', import.meta.url), 'utf8'),
  readFile(new URL('../src/schema.js', import.meta.url), 'utf8'),
  readFile(new URL('../public/classroom.js', import.meta.url), 'utf8'),
  readFile(new URL('../src/server.js', import.meta.url), 'utf8')
]);

test('science lab generation is teacher-only and scoped to the exact active lesson assignment', () => {
  const route = lab.slice(lab.indexOf("app.post('/api/teacher/lessons/:id/lab-activities/generate'"));
  assert.match(route, /auth, allow\('teacher'\)/);
  assert.match(route, /s\.school_id=\$2 AND s\.teacher_id=\$3/);
  assert.match(route, /ta\.status='active'/);
  assert.match(route, /ag\.status='active'/);
  assert.match(route, /ag\.section IS NOT DISTINCT FROM s\.section/);
  assert.match(route, /school_academic_year_settings/);
  assert.match(route, /SUBJECT_PATTERN/);
});

test('OpenRouter credentials stay on the server and the model is configurable', () => {
  assert.match(lab, /process\.env\.OPENROUTER_API_KEY/);
  assert.match(lab, /qwen\/qwen3\.6-flash/);
  assert.match(lab, /https:\/\/openrouter\.ai\/api\/v1\/chat\/completions/);
  assert.doesNotMatch(classroom, /OPENROUTER_API_KEY|sk-or-v1/);
  assert.match(server, /registerScienceLabRoutes\(app/);
});

test('AI question generation requires a strict schema and validates model output', () => {
  assert.match(lab, /response_format:\s*\{/);
  assert.match(lab, /type:\s*'json_schema'/);
  assert.match(lab, /strict:\s*true/);
  assert.match(lab, /validateGeneratedQuestions/);
  assert.match(lab, /correct_index/);
});

test('student responses never receive answer keys and each activity permits one attempt', () => {
  const publicMapper = lab.slice(lab.indexOf('function publicQuestions'), lab.indexOf('function validateGeneratedQuestions'));
  assert.match(publicMapper, /question_text/);
  assert.match(publicMapper, /options/);
  assert.doesNotMatch(publicMapper, /correct_index|explanation/);
  assert.match(schema, /UNIQUE\(activity_id,student_id\)/);
  assert.match(lab, /lab_attempt_already_completed/);
  assert.match(lab, /ON CONFLICT\(activity_id,student_id\) DO NOTHING/);
});

test('student must submit all answers and a short activity report', () => {
  assert.match(lab, /report\.trim\(\)\.length < 10/);
  assert.match(lab, /all_lab_questions_required/);
  assert.match(lab, /student_report=\$4/);
  assert.match(schema, /student_report text NOT NULL DEFAULT ''/);
});

test('daily AI generation quota is atomically enforced', () => {
  assert.match(lab, /OPENROUTER_DAILY_GENERATION_LIMIT/);
  assert.match(lab, /ON CONFLICT\(school_id,teacher_id,usage_date\)/);
  assert.match(lab, /WHERE lab_ai_generation_usage\.requests < \$3/);
  assert.match(lab, /lab_daily_generation_limit_reached/);
  assert.match(schema, /CREATE TABLE IF NOT EXISTS lab_ai_generation_usage/);
});

test('teacher review and student lab activities are rendered inside lesson views', () => {
  assert.match(classroom, /مختبر الأنشطة التفاعلية/);
  assert.match(classroom, /اعتماد ونشر النشاط/);
  assert.match(classroom, /تقارير الطلاب ونتائجهم/);
  assert.match(classroom, /تقريرك المختصر عن النشاط/);
  assert.match(classroom, /محاولة واحدة فقط/);
});

test('school retirement inventory preserves science lab activities and student reports', () => {
  assert.match(server, /lab_activities la WHERE la\.lesson_id=ls\.id/);
  assert.match(server, /lab_activities_retained/);
  assert.match(server, /lab_attempts_retained/);
  assert.match(server, /\['lab_activities', 'SELECT to_jsonb\(t\) AS row_json FROM lab_activities/);
  assert.match(server, /\['lab_attempts', 'SELECT to_jsonb\(t\) AS row_json FROM lab_attempts/);
});
