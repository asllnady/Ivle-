import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import pg from 'pg';
import { registerScienceLabRoutes } from './science-lab.js';
import { createHash, randomInt, randomUUID } from 'node:crypto';
const {Pool}=pg;
const app=express(); app.use(helmet({contentSecurityPolicy:false})); app.use(cors()); app.use(express.json({limit:'8mb'}));
const pool=new Pool({connectionString:process.env.DATABASE_URL,ssl:process.env.DATABASE_URL?.includes('localhost')?false:{rejectUnauthorized:true}});
const q=(sql,params=[])=>pool.query(sql,params);
const pin=()=>String(randomInt(100000,1000000));
const tokenFor=u=>jwt.sign({sub:u.id,role:u.role,school_id:u.school_id,grade:u.grade||null,section:u.section||null,must_change_password:!!u.must_change_password},process.env.JWT_SECRET,{expiresIn:'12h',issuer:'unified-learning-platform'});
async function auth(req,res,next){try{const h=req.headers.authorization||'';const t=h.startsWith('Bearer ')?h.slice(7):'';const claims=jwt.verify(t,process.env.JWT_SECRET,{issuer:'unified-learning-platform'});const current=await q('SELECT u.id,u.role,u.school_id,u.is_active,u.must_change_password,u.grade,u.section,s.status AS school_status FROM users u LEFT JOIN schools s ON s.id=u.school_id WHERE u.id=$1',[claims.sub]);if(!current.rowCount||!current.rows[0].is_active||current.rows[0].role!==claims.role||current.rows[0].school_id!==claims.school_id)return res.status(401).json({error:'account_inactive_or_changed'});const user=current.rows[0];if(user.role!=='super_admin'&&user.school_status!=='active')return res.status(403).json({error:'school_suspended'});req.user={...claims,grade:user.grade||null,section:user.section||null,must_change_password:user.must_change_password};if(req.user.must_change_password&&!['/api/me','/api/auth/change-password'].includes(req.path))return res.status(403).json({error:'password_change_required'});next()}catch(e){if(e?.name==='JsonWebTokenError'||e?.name==='TokenExpiredError'||e?.name==='NotBeforeError')return res.status(401).json({error:'unauthorized'});console.error('authentication_lookup_failed',e);return res.status(503).json({error:'authentication_unavailable'})}}
const allow=(...roles)=>(req,res,next)=>roles.includes(req.user.role)?next():res.status(403).json({error:'forbidden'});
registerScienceLabRoutes(app,{auth,allow,q});
function xmlEscape(value){return String(value??'').replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;').replace(/'/g,'&apos;');}
function crc32(buffer){let crc=0xffffffff;for(const byte of buffer){crc^=byte;for(let bit=0;bit<8;bit++)crc=(crc>>>1)^((crc&1)?0xedb88320:0);}return (crc^0xffffffff)>>>0;}
function makeXlsx(sheets){
 const files=[],columnName=n=>{let out='';while(n){const r=(n-1)%26;out=String.fromCharCode(65+r)+out;n=Math.floor((n-1)/26);}return out;};
 sheets.forEach((sheet,index)=>{
  const rows=[sheet.headers,...sheet.rows],widths=sheet.headers.map((h,i)=>Math.min(42,Math.max(12,String(h).length,...sheet.rows.slice(0,100).map(r=>String(r[i]??'').length))+2));
  const cols=widths.map((w,i)=>'<col min="'+(i+1)+'" max="'+(i+1)+'" width="'+w+'" customWidth="1"/>').join('');
  const body=rows.map((row,ri)=>'<row r="'+(ri+1)+'">'+row.map((value,ci)=>{const ref=columnName(ci+1)+(ri+1);if(typeof value==='number'&&Number.isFinite(value))return '<c r="'+ref+'"><v>'+value+'</v></c>';return '<c r="'+ref+'" t="inlineStr"><is><t xml:space="preserve">'+xmlEscape(value)+'</t></is></c>';}).join('')+'</row>').join('');
  files.push({name:'xl/worksheets/sheet'+(index+1)+'.xml',data:'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetViews><sheetView workbookViewId="0" rightToLeft="1"/></sheetViews><cols>'+cols+'</cols><sheetData>'+body+'</sheetData><autoFilter ref="A1:'+columnName(sheet.headers.length)+Math.max(1,rows.length)+'"/></worksheet>'});
 });
 files.push({name:'[Content_Types].xml',data:'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>'+sheets.map((_,i)=>'<Override PartName="/xl/worksheets/sheet'+(i+1)+'.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>').join('')+'</Types>'});
 files.push({name:'_rels/.rels',data:'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>'});
 files.push({name:'xl/workbook.xml',data:'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>'+sheets.map((s,i)=>'<sheet name="'+xmlEscape(s.name)+'" sheetId="'+(i+1)+'" r:id="rId'+(i+1)+'"/>').join('')+'</sheets></workbook>'});
 files.push({name:'xl/_rels/workbook.xml.rels',data:'<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">'+sheets.map((_,i)=>'<Relationship Id="rId'+(i+1)+'" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet'+(i+1)+'.xml"/>').join('')+'</Relationships>'});
 const local=[],central=[];let offset=0;
 for(const file of files){const name=Buffer.from(file.name,'utf8'),data=Buffer.from(file.data,'utf8'),crc=crc32(data),lh=Buffer.alloc(30);lh.writeUInt32LE(0x04034b50,0);lh.writeUInt16LE(20,4);lh.writeUInt16LE(0,6);lh.writeUInt16LE(0,8);lh.writeUInt16LE(0,10);lh.writeUInt16LE(0x21,12);lh.writeUInt32LE(crc,14);lh.writeUInt32LE(data.length,18);lh.writeUInt32LE(data.length,22);lh.writeUInt16LE(name.length,26);lh.writeUInt16LE(0,28);local.push(lh,name,data);const ch=Buffer.alloc(46);ch.writeUInt32LE(0x02014b50,0);ch.writeUInt16LE(20,4);ch.writeUInt16LE(20,6);ch.writeUInt16LE(0,8);ch.writeUInt16LE(0,10);ch.writeUInt16LE(0,12);ch.writeUInt16LE(0x21,14);ch.writeUInt32LE(crc,16);ch.writeUInt32LE(data.length,20);ch.writeUInt32LE(data.length,24);ch.writeUInt16LE(name.length,28);ch.writeUInt16LE(0,30);ch.writeUInt16LE(0,32);ch.writeUInt16LE(0,34);ch.writeUInt16LE(0,36);ch.writeUInt32LE(0,38);ch.writeUInt32LE(offset,42);central.push(ch,name);offset+=lh.length+name.length+data.length;}
 const centralSize=central.reduce((n,b)=>n+b.length,0),end=Buffer.alloc(22);end.writeUInt32LE(0x06054b50,0);end.writeUInt16LE(0,4);end.writeUInt16LE(0,6);end.writeUInt16LE(files.length,8);end.writeUInt16LE(files.length,10);end.writeUInt32LE(centralSize,12);end.writeUInt32LE(offset,16);end.writeUInt16LE(0,20);return Buffer.concat([...local,...central,end]);
}
const sameSchool=(req,res,next)=>{if(req.user.role==='super_admin'||req.params.schoolId===req.user.school_id)return next();return res.status(403).json({error:'school_scope_violation'})};
/* School-admin assessment overview and year-preserving result reports. */
app.get('/api/admin/assessments',auth,allow('school_admin'),async(req,res)=>{
 const year=String(req.query.academic_year||'').trim();
 const type=String(req.query.assessment_type||'').trim();
 const termId=String(req.query.academic_term_id||'').trim();
 if(year&&!/^\d{4}-\d{4}$/.test(year))return res.status(400).json({error:'invalid_academic_year'});
 if(type&&!['monthly','midterm','final'].includes(type))return res.status(400).json({error:'invalid_assessment_type'});
 if(termId&&!/^[0-9a-f-]{36}$/i.test(termId))return res.status(400).json({error:'invalid_academic_term_id'});
 const current=await q('SELECT academic_year FROM school_academic_year_settings WHERE school_id=$1',[req.user.school_id]);
 const selectedYear=year||current.rows[0]?.academic_year||'2026-2027';
 const rows=await q(`SELECT a.id,a.academic_year,a.assessment_type,a.period_label,a.term,a.title,a.grade,a.section,a.max_score,a.delivery_mode,a.status,a.created_at,concat_ws(' — ',b.title,b.part_label) AS book_title,u.full_name AS teacher_name,
 (SELECT count(*)::int FROM assessment_audience aa WHERE aa.assessment_id=a.id AND aa.school_id=a.school_id AND aa.academic_year=a.academic_year) AS student_count,
 (SELECT count(*)::int FROM assessment_results z WHERE z.assessment_id=a.id AND z.school_id=a.school_id AND z.academic_year=a.academic_year) AS result_count,
 (SELECT count(*)::int FROM assessment_attempts t WHERE t.assessment_id=a.id AND t.school_id=a.school_id AND t.academic_year=a.academic_year) AS attempt_count,
 COALESCE(er.approved,false) AS email_release_approved,er.approved_at AS email_release_approved_at
 FROM assessments a JOIN books b ON b.id=a.book_id AND b.school_id=a.school_id LEFT JOIN school_grade_levels g ON g.id=a.grade_level_id AND g.school_id=a.school_id LEFT JOIN school_academic_stages st ON st.id=g.stage_id AND st.school_id=g.school_id JOIN users u ON u.id=a.teacher_id AND u.school_id=a.school_id
 LEFT JOIN assessment_email_releases er ON er.assessment_id=a.id AND er.school_id=a.school_id
 WHERE a.school_id=$1 AND a.academic_year=$2 AND ($3='' OR a.assessment_type=$3) AND ($4::uuid IS NULL OR a.academic_term_id=$4::uuid)
 ORDER BY a.created_at DESC`,[req.user.school_id,selectedYear,type,termId||null]);
 res.json(rows.rows);
});
app.put('/api/admin/assessments/:id/email-release',auth,allow('school_admin'),async(req,res)=>{
 const approved=req.body?.approved;
 if(typeof approved!=='boolean')return res.status(400).json({error:'approved_boolean_required'});
 const assessment=await q("SELECT id,assessment_type FROM assessments WHERE id=$1 AND school_id=$2",[req.params.id,req.user.school_id]);
 if(!assessment.rowCount)return res.status(404).json({error:'assessment_not_found'});
 if(!['midterm','final'].includes(assessment.rows[0].assessment_type))return res.status(409).json({error:'email_release_only_for_midterm_and_final'});
 const saved=await q(`INSERT INTO assessment_email_releases(assessment_id,school_id,approved,approved_by,approved_at,updated_at)
 VALUES($1,$2,$3,CASE WHEN $3 THEN $4::uuid ELSE NULL::uuid END,CASE WHEN $3 THEN now() ELSE NULL END,now())
 ON CONFLICT(assessment_id) DO UPDATE SET approved=EXCLUDED.approved,approved_by=EXCLUDED.approved_by,approved_at=EXCLUDED.approved_at,updated_at=now()
 WHERE assessment_email_releases.school_id=EXCLUDED.school_id
 RETURNING assessment_id,approved,approved_by,approved_at,updated_at`,[req.params.id,req.user.school_id,approved,req.user.sub]);
 if(!saved.rowCount)return res.status(404).json({error:'assessment_not_found'});
 res.json(saved.rows[0]);
});
app.get('/api/admin/export/students.xlsx',auth,allow('school_admin'),async(req,res)=>{
 const year=String(req.query.academic_year||'').trim(),grade=String(req.query.grade||'').trim(),section=String(req.query.section||'').trim();
 if(year&&!/^\d{4}-\d{4}$/.test(year))return res.status(400).json({error:'invalid_academic_year'});
 const current=await q('SELECT academic_year FROM school_academic_year_settings WHERE school_id=$1',[req.user.school_id]);
 const selectedYear=year||current.rows[0]?.academic_year||'2026-2027',filters=[req.user.school_id,selectedYear,grade,section];
 const students=await q("WITH current_enrollments AS (SELECT en.student_id,COALESCE(en.stage_name,'') AS stage_name,en.grade,COALESCE(en.section,'') AS section,en.academic_year,en.status FROM enrollments en WHERE en.school_id=$1 AND en.academic_year=$2 AND en.status IN ('active','completed')), latest_audience_classes AS (SELECT DISTINCT ON (aa.student_id) aa.student_id,COALESCE(aa.stage_name_snapshot,'') AS stage_name,aa.grade_snapshot AS grade,COALESCE(aa.section_snapshot,'') AS section,aa.academic_year,aa.enrollment_status_snapshot AS status FROM assessment_audience aa JOIN assessments a ON a.id=aa.assessment_id AND a.school_id=aa.school_id AND a.academic_year=aa.academic_year WHERE aa.school_id=$1 AND aa.academic_year=$2 ORDER BY aa.student_id,aa.included_at DESC,a.created_at DESC,aa.assessment_id DESC), roster AS (SELECT student_id,stage_name,grade,section,academic_year,status FROM current_enrollments UNION ALL SELECT ac.student_id,ac.stage_name,ac.grade,ac.section,ac.academic_year,ac.status FROM latest_audience_classes ac WHERE NOT EXISTS (SELECT 1 FROM current_enrollments ce WHERE ce.student_id=ac.student_id)) SELECT u.full_name,u.login_id,r.stage_name,r.grade,r.section,r.academic_year,r.status FROM roster r JOIN users u ON u.id=r.student_id AND u.school_id=$1 AND u.role='student' WHERE ($3='' OR r.grade=$3) AND ($4='' OR r.section=$4) ORDER BY r.grade,r.section,u.full_name",filters);
 const grades=await q("SELECT u.full_name,u.login_id,COALESCE(aa.stage_name_snapshot,'') AS stage_name,aa.grade_snapshot AS grade,COALESCE(aa.section_snapshot,'') AS section,b.subject,concat_ws(' — ',b.title,b.part_label) AS book_title,COUNT(a.id) FILTER(WHERE a.assessment_type='monthly')::int AS monthly_count,COUNT(z.id) FILTER(WHERE a.assessment_type='monthly')::int AS monthly_recorded,COALESCE(SUM(z.score) FILTER(WHERE a.assessment_type='monthly'),0)::numeric AS monthly_score,COALESCE(SUM(z.max_score) FILTER(WHERE a.assessment_type='monthly'),0)::numeric AS monthly_max,COUNT(a.id) FILTER(WHERE a.assessment_type='midterm')::int AS midterm_count,COUNT(z.id) FILTER(WHERE a.assessment_type='midterm')::int AS midterm_recorded,COALESCE(SUM(z.score) FILTER(WHERE a.assessment_type='midterm'),0)::numeric AS midterm_score,COALESCE(SUM(z.max_score) FILTER(WHERE a.assessment_type='midterm'),0)::numeric AS midterm_max,COUNT(a.id) FILTER(WHERE a.assessment_type='final')::int AS final_count,COUNT(z.id) FILTER(WHERE a.assessment_type='final')::int AS final_recorded,COALESCE(SUM(z.score) FILTER(WHERE a.assessment_type='final'),0)::numeric AS final_score,COALESCE(SUM(z.max_score) FILTER(WHERE a.assessment_type='final'),0)::numeric AS final_max FROM assessment_audience aa JOIN users u ON u.id=aa.student_id AND u.school_id=aa.school_id AND u.role='student' JOIN assessments a ON a.id=aa.assessment_id AND a.school_id=aa.school_id AND a.academic_year=aa.academic_year AND a.status IN ('published','closed','archived') JOIN books b ON b.id=a.book_id AND b.school_id=a.school_id LEFT JOIN assessment_results z ON z.assessment_id=a.id AND z.student_id=aa.student_id AND z.school_id=aa.school_id AND z.academic_year=aa.academic_year AND z.teacher_approved=true WHERE aa.school_id=$1 AND aa.academic_year=$2 AND ($3='' OR aa.grade_snapshot=$3) AND ($4='' OR COALESCE(aa.section_snapshot,'')=$4) GROUP BY u.full_name,u.login_id,aa.stage_name_snapshot,aa.grade_snapshot,aa.section_snapshot,b.subject,b.title,b.part_label ORDER BY aa.grade_snapshot,aa.section_snapshot,u.full_name,b.subject,b.title",filters);
 const details=await q("SELECT u.full_name,u.login_id,COALESCE(aa.stage_name_snapshot,'') AS stage_name,aa.grade_snapshot AS grade,COALESCE(aa.section_snapshot,'') AS section,b.subject,a.title AS assessment_title,CASE a.assessment_type WHEN 'monthly' THEN 'شهري' WHEN 'midterm' THEN 'نصفي' WHEN 'final' THEN 'نهاية العام' END AS assessment_type,a.period_label,a.term,a.max_score,z.score,CASE WHEN z.id IS NULL THEN 'غير مسجلة' WHEN z.teacher_approved THEN 'معتمدة' ELSE 'بانتظار اعتماد المعلم' END AS result_status,CASE z.result_source WHEN 'online' THEN 'إلكتروني' WHEN 'paper' THEN 'ورقي' ELSE '' END AS result_source,z.recorded_at,COALESCE(z.feedback,'') AS feedback FROM assessment_audience aa JOIN users u ON u.id=aa.student_id AND u.school_id=aa.school_id AND u.role='student' JOIN assessments a ON a.id=aa.assessment_id AND a.school_id=aa.school_id AND a.academic_year=aa.academic_year AND a.status IN ('published','closed','archived') JOIN books b ON b.id=a.book_id AND b.school_id=a.school_id LEFT JOIN assessment_results z ON z.assessment_id=a.id AND z.student_id=aa.student_id AND z.school_id=aa.school_id AND z.academic_year=aa.academic_year WHERE aa.school_id=$1 AND aa.academic_year=$2 AND ($3='' OR aa.grade_snapshot=$3) AND ($4='' OR COALESCE(aa.section_snapshot,'')=$4) ORDER BY aa.grade_snapshot,aa.section_snapshot,u.full_name,b.subject,a.assessment_type,a.created_at",filters);
 const num=v=>v===null||v===undefined||v===''?null:Number(v);
 const sheets=[
  {name:'بيانات الطلاب',headers:['اسم الطالب','رقم القيد','المرحلة','الصف','الشعبة','السنة الدراسية','حالة التسجيل'],rows:students.rows.map(x=>[x.full_name,x.login_id,x.stage_name,x.grade,x.section,x.academic_year,x.status==='active'?'نشط':'مكتمل'])},
  {name:'ملخص درجات المواد',headers:['اسم الطالب','رقم القيد','المرحلة','الصف','الشعبة','المادة','المنهج','عدد الشهري','المسجل الشهري','درجة الشهري','النهاية العظمى للشهري','عدد النصفي','المسجل النصفي','درجة النصفي','النهاية العظمى للنصفي','عدد النهائي','المسجل النهائي','درجة النهائي','النهاية العظمى للنهائي'],rows:grades.rows.map(x=>[x.full_name,x.login_id,x.stage_name,x.grade,x.section,x.subject,x.book_title,num(x.monthly_count),num(x.monthly_recorded),num(x.monthly_score),num(x.monthly_max),num(x.midterm_count),num(x.midterm_recorded),num(x.midterm_score),num(x.midterm_max),num(x.final_count),num(x.final_recorded),num(x.final_score),num(x.final_max)])},
  {name:'تفاصيل الاختبارات',headers:['اسم الطالب','رقم القيد','المرحلة','الصف','الشعبة','المادة','اسم الاختبار','نوع الاختبار','الفترة','الفصل','الدرجة القصوى','الدرجة','حالة النتيجة','مصدر النتيجة','تاريخ التسجيل','ملاحظات'],rows:details.rows.map(x=>[x.full_name,x.login_id,x.stage_name,x.grade,x.section,x.subject,x.assessment_title,x.assessment_type,x.period_label,x.term,num(x.max_score),x.result_status==='معتمدة'?num(x.score):null,x.result_status,x.result_source,x.recorded_at?new Date(x.recorded_at).toLocaleString('en-GB'):'',x.feedback])}
 ];
 const file=makeXlsx(sheets),safeYear=selectedYear.replace(/[^0-9-]/g,'');
 res.setHeader('Content-Type','application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
 res.setHeader('Content-Disposition','attachment; filename="student-grades-'+safeYear+'.xlsx"');
 res.setHeader('Cache-Control','no-store');res.send(file);
});
app.get('/api/admin/annual-grade-report',auth,allow('school_admin'),async(req,res)=>{
 const year=String(req.query.academic_year||'').trim();
 const grade=String(req.query.grade||'').trim();
 const section=String(req.query.section||'').trim();
 if(year&&!/^\d{4}-\d{4}$/.test(year))return res.status(400).json({error:'invalid_academic_year'});
 const current=await q('SELECT academic_year FROM school_academic_year_settings WHERE school_id=$1',[req.user.school_id]);
 const selectedYear=year||current.rows[0]?.academic_year||'2026-2027';
 const rows=await q(`SELECT aa.student_id,u.full_name,COALESCE(aa.stage_name_snapshot,'') AS stage_name,aa.grade_snapshot AS grade,aa.grade_level_id_snapshot AS grade_level_id,aa.section_snapshot AS section,b.id AS book_id,concat_ws(' — ',b.title,b.part_label) AS book_title,
 COUNT(a.id) FILTER(WHERE a.assessment_type='monthly')::int AS monthly_exam_count,
 COUNT(z.id) FILTER(WHERE a.assessment_type='monthly')::int AS monthly_recorded_count,
 COALESCE(SUM(z.score) FILTER(WHERE a.assessment_type='monthly'),0) AS monthly_score,
 COALESCE(SUM(z.max_score) FILTER(WHERE a.assessment_type='monthly'),0) AS monthly_max_score,
 COUNT(a.id) FILTER(WHERE a.assessment_type='midterm')::int AS midterm_exam_count,
 COUNT(z.id) FILTER(WHERE a.assessment_type='midterm')::int AS midterm_recorded_count,
 COALESCE(SUM(z.score) FILTER(WHERE a.assessment_type='midterm'),0) AS midterm_score,
 COALESCE(SUM(z.max_score) FILTER(WHERE a.assessment_type='midterm'),0) AS midterm_max_score,
 COUNT(a.id) FILTER(WHERE a.assessment_type='final')::int AS final_exam_count,
 COUNT(z.id) FILTER(WHERE a.assessment_type='final')::int AS final_recorded_count,
 COALESCE(SUM(z.score) FILTER(WHERE a.assessment_type='final'),0) AS final_score,
 COALESCE(SUM(z.max_score) FILTER(WHERE a.assessment_type='final'),0) AS final_max_score,
 CASE WHEN COUNT(a.id)>0 AND COUNT(a.id)=COUNT(z.id) THEN 'complete' ELSE 'incomplete' END AS result_status
 FROM assessment_audience aa
 JOIN users u ON u.id=aa.student_id AND u.school_id=aa.school_id AND u.role='student'
 JOIN assessments a ON a.id=aa.assessment_id AND a.school_id=aa.school_id AND a.academic_year=aa.academic_year AND a.status IN ('published','closed','archived')
 JOIN books b ON b.id=a.book_id AND b.school_id=a.school_id
 LEFT JOIN assessment_results z ON z.assessment_id=a.id AND z.student_id=aa.student_id AND z.school_id=aa.school_id AND z.academic_year=aa.academic_year AND z.teacher_approved=true
 WHERE aa.school_id=$1 AND aa.academic_year=$2
 AND ($3='' OR aa.grade_snapshot=$3) AND ($4='' OR COALESCE(aa.section_snapshot,'')=$4)
 GROUP BY aa.student_id,u.full_name,aa.stage_name_snapshot,aa.grade_snapshot,aa.grade_level_id_snapshot,aa.section_snapshot,b.id,b.title,b.part_label
 ORDER BY aa.grade_snapshot,aa.section_snapshot,u.full_name,b.title`,[req.user.school_id,selectedYear,grade,section]);
 res.json({academic_year:selectedYear,rows:rows.rows});
});
app.get('/api/admin/assessments/:id/report',auth,allow('school_admin'),async(req,res)=>{
 const a=await q(`SELECT a.id,a.academic_year,a.assessment_type,a.title,a.grade,a.grade_level_id,g.name AS grade_level_name,st.name AS stage_name,a.section,a.max_score,a.delivery_mode,a.status,concat_ws(' — ',b.title,b.part_label) AS book_title,u.full_name AS teacher_name
 FROM assessments a JOIN books b ON b.id=a.book_id AND b.school_id=a.school_id LEFT JOIN school_grade_levels g ON g.id=a.grade_level_id AND g.school_id=a.school_id LEFT JOIN school_academic_stages st ON st.id=g.stage_id AND st.school_id=g.school_id JOIN users u ON u.id=a.teacher_id AND u.school_id=a.school_id
 WHERE a.id=$1 AND a.school_id=$2`,[req.params.id,req.user.school_id]);
 if(!a.rowCount)return res.status(404).json({error:'assessment_not_found'});
 const students=await q(`SELECT u.id AS student_id,u.full_name,aa.stage_name_snapshot AS stage_name,aa.grade_snapshot AS grade,aa.section_snapshot AS section,z.score,z.max_score,z.result_source,z.feedback,z.recorded_at
 FROM assessment_audience aa JOIN users u ON u.id=aa.student_id AND u.school_id=aa.school_id AND u.role='student'
 LEFT JOIN assessment_results z ON z.assessment_id=aa.assessment_id AND z.student_id=u.id AND z.school_id=aa.school_id AND z.academic_year=aa.academic_year
 WHERE aa.assessment_id=$1 AND aa.school_id=$2 AND aa.academic_year=$3
 ORDER BY u.full_name`,[req.params.id,req.user.school_id,a.rows[0].academic_year]);
 res.json({assessment:a.rows[0],students:students.rows});
});
async function init(){if(!process.env.DATABASE_URL||!process.env.JWT_SECRET)throw new Error('DATABASE_URL and JWT_SECRET are required');const schemaState=await q("SELECT to_regclass('public.users') AS users_table,to_regclass('public.assessments') AS assessments_table");if(!schemaState.rows[0]?.users_table||!schemaState.rows[0]?.assessments_table)throw new Error('Database schema is not initialized. Run npm run db:migrate before starting the server.');if(process.env.INITIAL_ADMIN_ID&&process.env.INITIAL_ADMIN_PIN){const x=await q('SELECT id FROM users WHERE login_id=$1',[process.env.INITIAL_ADMIN_ID]);if(!x.rowCount){const hash=await bcrypt.hash(process.env.INITIAL_ADMIN_PIN,12);await q("INSERT INTO users(full_name,login_id,password_hash,role,school_id,must_change_password) VALUES('مدير التطبيق',$1,$2,'super_admin',NULL,true)",[process.env.INITIAL_ADMIN_ID,hash]);}}}
app.get('/health',async(_req,res)=>{try{await q('SELECT 1');res.json({ok:true,service:'unified-learning-platform'})}catch{res.status(503).json({ok:false})}});
app.get('/api/openapi.json',(_req,res)=>res.json(openapi));
app.use('/api/docs',(req,res)=>res.sendFile(new URL('../public/docs.html',import.meta.url).pathname));
app.post('/api/auth/login',async(req,res)=>{try{const {login_id,password}=req.body||{};const r=await q(`SELECT u.*,s.status AS school_status FROM users u LEFT JOIN schools s ON s.id=u.school_id WHERE u.login_id=$1 AND u.is_active=true AND (u.role='super_admin' OR s.status='active')`,[login_id]);if(!r.rowCount||!(await bcrypt.compare(password||'',r.rows[0].password_hash)))return res.status(401).json({error:'invalid_credentials'});const u=r.rows[0];res.json({access_token:tokenFor(u),token_type:'Bearer',expires_in:43200,must_change_password:u.must_change_password,user:{id:u.id,full_name:u.full_name,role:u.role,school_id:u.school_id,grade:u.grade}})}catch(e){res.status(500).json({error:'login_failed'})}});
app.post('/api/auth/change-password',auth,async(req,res)=>{const {password}=req.body||{};if(typeof password!=='string'||password.length<10)return res.status(400).json({error:'password_min_10_chars'});const hash=await bcrypt.hash(password,12);const updated=await q('UPDATE users SET password_hash=$1,must_change_password=false WHERE id=$2 RETURNING id,school_id,role,grade,section,must_change_password',[hash,req.user.sub]);res.json({ok:true,must_change_password:false,access_token:tokenFor(updated.rows[0]),token_type:'Bearer',expires_in:43200})});
app.get('/api/me',auth,async(req,res)=>{const r=await q('SELECT id,full_name,login_id,role,school_id,grade,section,must_change_password FROM users WHERE id=$1',[req.user.sub]);res.json(r.rows[0]||{})});
app.get('/api/schools',auth,allow('super_admin'),async(_req,res)=>{const r=await q(`SELECT s.id,s.name,s.school_type,s.status,s.created_at,COUNT(DISTINCT u.id) FILTER(WHERE u.role='school_admin') AS admins,COUNT(DISTINCT u.id) FILTER(WHERE u.role='teacher') AS teachers,COUNT(DISTINCT u.id) FILTER(WHERE u.role='student') AS students FROM schools s LEFT JOIN users u ON u.school_id=s.id GROUP BY s.id ORDER BY s.created_at DESC`);res.json(r.rows)});
app.patch('/api/schools/:id/status',auth,allow('super_admin'),async(req,res)=>{const {status}=req.body||{};if(!['active','suspended'].includes(status))return res.status(400).json({error:'invalid_school_status'});const r=await q('UPDATE schools SET status=$1 WHERE id=$2 RETURNING id,name,status',[status,req.params.id]);if(!r.rowCount)return res.status(404).json({error:'school_not_found'});res.json(r.rows[0])});
const schoolRetirementSnapshotQueries = [
 ['schools', 'SELECT to_jsonb(t) AS row_json FROM schools t WHERE t.id=$1'],
 ['users', 'SELECT to_jsonb(t) AS row_json FROM users t WHERE t.school_id=$1'],
 ['school_academic_year_settings', 'SELECT to_jsonb(t) AS row_json FROM school_academic_year_settings t WHERE t.school_id=$1'],
 ['enrollments', 'SELECT to_jsonb(t) AS row_json FROM enrollments t WHERE t.school_id=$1'],
 ['books', 'SELECT to_jsonb(t) AS row_json FROM books t WHERE t.school_id=$1'],
 ['units', 'SELECT to_jsonb(t) AS row_json FROM units t JOIN books p ON p.id=t.book_id WHERE p.school_id=$1'],
 ['lessons_chunks', 'SELECT to_jsonb(t) AS row_json FROM lessons_chunks t JOIN books p ON p.id=t.book_id WHERE p.school_id=$1'],
 ['teacher_book_assignments', 'SELECT to_jsonb(t) AS row_json FROM teacher_book_assignments t WHERE t.school_id=$1'],
 ['school_curriculum_settings', 'SELECT to_jsonb(t) AS row_json FROM school_curriculum_settings t WHERE t.school_id=$1'],
 ['student_questions', 'SELECT to_jsonb(t) AS row_json FROM student_questions t WHERE t.school_id=$1'],
 ['teacher_assignments', 'SELECT to_jsonb(t) AS row_json FROM teacher_assignments t WHERE t.school_id=$1'],
 ['teacher_assignment_grades', 'SELECT to_jsonb(t) AS row_json FROM teacher_assignment_grades t JOIN teacher_assignments p ON p.id=t.assignment_id WHERE p.school_id=$1'],
 ['teacher_lesson_sessions', 'SELECT to_jsonb(t) AS row_json FROM teacher_lesson_sessions t WHERE t.school_id=$1'],
 ['lab_ai_generation_usage', 'SELECT to_jsonb(t) AS row_json FROM lab_ai_generation_usage t WHERE t.school_id=$1'],
 ['lab_activities', 'SELECT to_jsonb(t) AS row_json FROM lab_activities t WHERE t.school_id=$1'],
 ['lab_attempts', 'SELECT to_jsonb(t) AS row_json FROM lab_attempts t WHERE t.school_id=$1'],
 ['whiteboard_pages', 'SELECT to_jsonb(t) AS row_json FROM whiteboard_pages t JOIN teacher_lesson_sessions p ON p.id=t.session_id WHERE p.school_id=$1'],
 ['teacher_lesson_notes', 'SELECT to_jsonb(t) AS row_json FROM teacher_lesson_notes t JOIN teacher_lesson_sessions p ON p.id=t.session_id WHERE p.school_id=$1'],
 ['lesson_conversations', 'SELECT to_jsonb(t) AS row_json FROM lesson_conversations t WHERE t.school_id=$1'],
 ['lesson_messages', 'SELECT to_jsonb(t) AS row_json FROM lesson_messages t JOIN lesson_conversations p ON p.id=t.conversation_id WHERE p.school_id=$1'],
 ['lesson_schedule', 'SELECT to_jsonb(t) AS row_json FROM lesson_schedule t WHERE t.school_id=$1'],
 ['lesson_homework', 'SELECT to_jsonb(t) AS row_json FROM lesson_homework t WHERE t.school_id=$1'],
 ['homework_questions', 'SELECT to_jsonb(t) AS row_json FROM homework_questions t JOIN lesson_homework p ON p.id=t.homework_id WHERE p.school_id=$1'],
 ['homework_submissions', 'SELECT to_jsonb(t) AS row_json FROM homework_submissions t WHERE t.school_id=$1'],
 ['homework_answers', 'SELECT to_jsonb(t) AS row_json FROM homework_answers t JOIN homework_submissions p ON p.id=t.submission_id WHERE p.school_id=$1'],
 ['school_academic_stages', 'SELECT to_jsonb(t) AS row_json FROM school_academic_stages t WHERE t.school_id=$1'],
 ['school_grade_levels', 'SELECT to_jsonb(t) AS row_json FROM school_grade_levels t WHERE t.school_id=$1'],
 ['assessments', 'SELECT to_jsonb(t) AS row_json FROM assessments t WHERE t.school_id=$1'],
 ['assessment_questions', 'SELECT to_jsonb(t) AS row_json FROM assessment_questions t JOIN assessments p ON p.id=t.assessment_id WHERE p.school_id=$1'],
 ['assessment_attempts', 'SELECT to_jsonb(t) AS row_json FROM assessment_attempts t WHERE t.school_id=$1'],
 ['assessment_answers', 'SELECT to_jsonb(t) AS row_json FROM assessment_answers t JOIN assessment_attempts p ON p.id=t.attempt_id WHERE p.school_id=$1'],
 ['assessment_results', 'SELECT to_jsonb(t) AS row_json FROM assessment_results t WHERE t.school_id=$1'],
 ['assessment_email_releases', 'SELECT to_jsonb(t) AS row_json FROM assessment_email_releases t WHERE t.school_id=$1'],
 ['assessment_email_delivery_logs', 'SELECT to_jsonb(t) AS row_json FROM assessment_email_delivery_logs t WHERE t.school_id=$1'],
];
async function getSchoolRetirementInventory(client,schoolId){
 const result=await client.query(`SELECT s.id AS school_id,s.name,s.status,
  jsonb_build_object(
   'accounts',(SELECT COUNT(*)::int FROM users u WHERE u.school_id=s.id),
   'active_accounts',(SELECT COUNT(*)::int FROM users u WHERE u.school_id=s.id AND u.is_active=true),
   'enrollments',(SELECT COUNT(*)::int FROM enrollments e WHERE e.school_id=s.id),
   'academic_stages',(SELECT COUNT(*)::int FROM school_academic_stages st WHERE st.school_id=s.id),
   'grade_levels',(SELECT COUNT(*)::int FROM school_grade_levels g WHERE g.school_id=s.id),
   'teacher_assignments',(SELECT COUNT(*)::int FROM teacher_assignments ta WHERE ta.school_id=s.id),
   'assignment_mappings',(SELECT COUNT(*)::int FROM teacher_assignment_grades ag JOIN teacher_assignments ta ON ta.id=ag.assignment_id WHERE ta.school_id=s.id),
   'teacher_book_assignments',(SELECT COUNT(*)::int FROM teacher_book_assignments tba WHERE tba.school_id=s.id),
   'books',(SELECT COUNT(*)::int FROM books b WHERE b.school_id=s.id),
   'units',(SELECT COUNT(*)::int FROM units un JOIN books b ON b.id=un.book_id WHERE b.school_id=s.id),
   'lesson_chunks',(SELECT COUNT(*)::int FROM lessons_chunks lc JOIN books b ON b.id=lc.book_id WHERE b.school_id=s.id),
   'lesson_sessions',(SELECT COUNT(*)::int FROM teacher_lesson_sessions ls WHERE ls.school_id=s.id),
   'lab_activities',(SELECT COUNT(*)::int FROM lab_activities la WHERE la.school_id=s.id),
   'lab_attempts',(SELECT COUNT(*)::int FROM lab_attempts la WHERE la.school_id=s.id),
   'lesson_notes',(SELECT COUNT(*)::int FROM teacher_lesson_notes n JOIN teacher_lesson_sessions ls ON ls.id=n.session_id WHERE ls.school_id=s.id),
   'whiteboard_pages',(SELECT COUNT(*)::int FROM whiteboard_pages wp JOIN teacher_lesson_sessions ls ON ls.id=wp.session_id WHERE ls.school_id=s.id),
   'lesson_schedule',(SELECT COUNT(*)::int FROM lesson_schedule sc WHERE sc.school_id=s.id),
   'lesson_homework',(SELECT COUNT(*)::int FROM lesson_homework h WHERE h.school_id=s.id),
   'homework_questions',(SELECT COUNT(*)::int FROM homework_questions hq JOIN lesson_homework h ON h.id=hq.homework_id WHERE h.school_id=s.id),
   'homework_submissions',(SELECT COUNT(*)::int FROM homework_submissions hs WHERE hs.school_id=s.id),
   'homework_answers',(SELECT COUNT(*)::int FROM homework_answers ha JOIN homework_submissions hs ON hs.id=ha.submission_id WHERE hs.school_id=s.id),
   'student_questions',(SELECT COUNT(*)::int FROM student_questions sq WHERE sq.school_id=s.id),
   'lesson_conversations',(SELECT COUNT(*)::int FROM lesson_conversations c WHERE c.school_id=s.id),
   'lesson_messages',(SELECT COUNT(*)::int FROM lesson_messages m JOIN lesson_conversations c ON c.id=m.conversation_id WHERE c.school_id=s.id),
   'assessments',(SELECT COUNT(*)::int FROM assessments a WHERE a.school_id=s.id),
   'assessment_questions',(SELECT COUNT(*)::int FROM assessment_questions aq JOIN assessments a ON a.id=aq.assessment_id WHERE a.school_id=s.id),
   'assessment_attempts',(SELECT COUNT(*)::int FROM assessment_attempts aa WHERE aa.school_id=s.id),
   'assessment_answers',(SELECT COUNT(*)::int FROM assessment_answers ans JOIN assessment_attempts aa ON aa.id=ans.attempt_id WHERE aa.school_id=s.id),
   'assessment_results',(SELECT COUNT(*)::int FROM assessment_results ar WHERE ar.school_id=s.id),
   'assessment_email_releases',(SELECT COUNT(*)::int FROM assessment_email_releases er WHERE er.school_id=s.id),
   'assessment_email_delivery_logs',(SELECT COUNT(*)::int FROM assessment_email_delivery_logs dl WHERE dl.school_id=s.id),
   'removable_homework',(SELECT COUNT(*)::int FROM lesson_homework h WHERE h.school_id=s.id AND NOT EXISTS(SELECT 1 FROM homework_submissions hs WHERE hs.homework_id=h.id)),
   'removable_lessons',(SELECT COUNT(*)::int FROM teacher_lesson_sessions ls WHERE ls.school_id=s.id
    AND NOT EXISTS(SELECT 1 FROM lesson_conversations c WHERE c.lesson_id=ls.id)
    AND NOT EXISTS(SELECT 1 FROM lesson_homework h JOIN homework_submissions hs ON hs.homework_id=h.id WHERE h.lesson_id=ls.id)
    AND NOT EXISTS(SELECT 1 FROM teacher_lesson_notes n WHERE n.session_id=ls.id)
    AND NOT EXISTS(SELECT 1 FROM whiteboard_pages wp WHERE wp.session_id=ls.id)
    AND NOT EXISTS(SELECT 1 FROM lab_activities la WHERE la.lesson_id=ls.id)),
   'removable_assignments',(SELECT COUNT(*)::int FROM teacher_assignments ta WHERE ta.school_id=s.id
    AND NOT EXISTS(SELECT 1 FROM assessments a WHERE a.assignment_id=ta.id)
    AND NOT EXISTS(SELECT 1 FROM teacher_lesson_sessions ls WHERE ls.assignment_id=ta.id AND (
     EXISTS(SELECT 1 FROM lesson_conversations c WHERE c.lesson_id=ls.id)
     OR EXISTS(SELECT 1 FROM lesson_homework h JOIN homework_submissions hs ON hs.homework_id=h.id WHERE h.lesson_id=ls.id)
     OR EXISTS(SELECT 1 FROM teacher_lesson_notes n WHERE n.session_id=ls.id)
     OR EXISTS(SELECT 1 FROM whiteboard_pages wp WHERE wp.session_id=ls.id)
     OR EXISTS(SELECT 1 FROM lab_activities la WHERE la.lesson_id=ls.id)
    ))),
   'removable_books',(SELECT COUNT(*)::int FROM books b WHERE b.school_id=s.id
    AND NOT EXISTS(SELECT 1 FROM assessments a WHERE a.book_id=b.id)
    AND NOT EXISTS(SELECT 1 FROM teacher_lesson_sessions ls WHERE ls.book_id=b.id AND (
     EXISTS(SELECT 1 FROM lesson_conversations c WHERE c.lesson_id=ls.id)
     OR EXISTS(SELECT 1 FROM lesson_homework h JOIN homework_submissions hs ON hs.homework_id=h.id WHERE h.lesson_id=ls.id)
     OR EXISTS(SELECT 1 FROM teacher_lesson_notes n WHERE n.session_id=ls.id)
     OR EXISTS(SELECT 1 FROM whiteboard_pages wp WHERE wp.session_id=ls.id)
     OR EXISTS(SELECT 1 FROM lab_activities la WHERE la.lesson_id=ls.id)
    ))),
   'removable_schedules',(SELECT COUNT(*)::int FROM lesson_schedule sc WHERE sc.school_id=s.id),
   'removable_curriculum_settings',(SELECT COUNT(*)::int FROM school_curriculum_settings cs WHERE cs.school_id=s.id),
   'removable_teacher_book_assignments',(SELECT COUNT(*)::int FROM teacher_book_assignments tba WHERE tba.school_id=s.id)
  ) AS counts
  FROM schools s WHERE s.id=$1`,[schoolId]);
 if(!result.rowCount)return null;
 const row=result.rows[0];
 const snapshot={};
 for(const [table,sql] of schoolRetirementSnapshotQueries){
  const rows=await client.query(sql+' ORDER BY to_jsonb(t)::text',[schoolId]);
  snapshot[table]=rows.rows.map(item=>item.row_json);
 }
 const fingerprint=createHash('sha256').update(JSON.stringify({snapshot,counts:row.counts})).digest('hex');
 return {...row,fingerprint};
}
app.post('/api/schools/:id/retirement-preview',auth,allow('super_admin'),async(req,res)=>{
 const client=await pool.connect();
 try{
  await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
  const row=await getSchoolRetirementInventory(client,req.params.id);
  await client.query('COMMIT');
  if(!row)return res.status(404).json({error:'school_not_found'});
  res.json({school_id:row.school_id,name:row.name,status:row.status,counts:row.counts,fingerprint:row.fingerprint,preview_only:true,notice:'هذه معاينة جرد فقط؛ لم يتم حذف أو تعديل أي سجل.'});
 }catch(error){await client.query('ROLLBACK').catch(()=>{});throw error;}finally{client.release();}
});
app.post('/api/schools/:id/retirement-execute',auth,allow('super_admin'),async(req,res)=>{
 const expectedFingerprint=String(req.body?.fingerprint||'');
 const confirmedName=String(req.body?.confirm_school_name||'');
 if(!expectedFingerprint||!confirmedName)return res.status(400).json({error:'fingerprint_and_school_name_confirmation_required'});
 const client=await pool.connect();
 try{
  await client.query('BEGIN ISOLATION LEVEL SERIALIZABLE');
  const locked=await client.query('SELECT id,name,status FROM schools WHERE id=$1 FOR UPDATE',[req.params.id]);
  if(!locked.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'school_not_found'});}
  const school=locked.rows[0];
  if(confirmedName!==school.name){await client.query('ROLLBACK');return res.status(400).json({error:'school_name_confirmation_mismatch'});}
  // Lock this school's existing records only. The school row lock also blocks new
  // rows whose school_id foreign key references this school while retirement runs.
  for(const [table,sql] of schoolRetirementSnapshotQueries){
   const lockSql=sql.replace('SELECT to_jsonb(t) AS row_json','SELECT t.ctid')+' ORDER BY t.ctid FOR UPDATE OF t';
   await client.query(lockSql,[school.id]);
  }
  const inventory=await getSchoolRetirementInventory(client,school.id);
  if(inventory.fingerprint!==expectedFingerprint){await client.query('ROLLBACK');return res.status(409).json({error:'school_data_changed_since_preview',preview_fingerprint:inventory.fingerprint});}
  const removed={};
  const run=async(key,sql)=>{const result=await client.query(sql,[school.id]);removed[key]=result.rowCount;};
  await run('lesson_schedules','DELETE FROM lesson_schedule WHERE school_id=$1');
  await run('curriculum_settings','DELETE FROM school_curriculum_settings WHERE school_id=$1');
  await run('teacher_book_assignments','DELETE FROM teacher_book_assignments WHERE school_id=$1');
  await run('homework_without_submissions',`DELETE FROM lesson_homework h WHERE h.school_id=$1 AND NOT EXISTS(SELECT 1 FROM homework_submissions hs WHERE hs.homework_id=h.id)`);
  await run('lessons_without_history',`DELETE FROM teacher_lesson_sessions ls WHERE ls.school_id=$1
   AND NOT EXISTS(SELECT 1 FROM lesson_conversations c WHERE c.lesson_id=ls.id)
   AND NOT EXISTS(SELECT 1 FROM lesson_homework h WHERE h.lesson_id=ls.id)
   AND NOT EXISTS(SELECT 1 FROM teacher_lesson_notes n WHERE n.session_id=ls.id)
   AND NOT EXISTS(SELECT 1 FROM whiteboard_pages wp WHERE wp.session_id=ls.id)
   AND NOT EXISTS(SELECT 1 FROM lab_activities la WHERE la.lesson_id=ls.id)`);
  await run('assignments_without_history',`DELETE FROM teacher_assignments ta WHERE ta.school_id=$1 AND NOT EXISTS(SELECT 1 FROM assessments a WHERE a.assignment_id=ta.id) AND NOT EXISTS(SELECT 1 FROM teacher_lesson_sessions ls WHERE ls.assignment_id=ta.id)`);
  await run('books_without_history',`DELETE FROM books b WHERE b.school_id=$1 AND NOT EXISTS(SELECT 1 FROM assessments a WHERE a.book_id=b.id) AND NOT EXISTS(SELECT 1 FROM teacher_lesson_sessions ls WHERE ls.book_id=b.id)`);
  const deactivated=await client.query('UPDATE users SET is_active=false WHERE school_id=$1 AND is_active=true',[school.id]);
  removed.accounts_deactivated=deactivated.rowCount;
  const suspended=await client.query("UPDATE schools SET status='suspended' WHERE id=$1 AND status<>'suspended' RETURNING id",[school.id]);
  removed.schools_suspended=suspended.rowCount;
  const retained=await client.query(`SELECT
   (SELECT COUNT(*)::int FROM users WHERE school_id=$1) AS accounts_retained,
   (SELECT COUNT(*)::int FROM enrollments WHERE school_id=$1) AS enrollments_retained,
   (SELECT COUNT(*)::int FROM student_questions WHERE school_id=$1) AS student_questions_retained,
   (SELECT COUNT(*)::int FROM lesson_conversations WHERE school_id=$1) AS conversations_retained,
   (SELECT COUNT(*)::int FROM teacher_lesson_notes n JOIN teacher_lesson_sessions ls ON ls.id=n.session_id WHERE ls.school_id=$1) AS lesson_notes_retained,
   (SELECT COUNT(*)::int FROM whiteboard_pages wp JOIN teacher_lesson_sessions ls ON ls.id=wp.session_id WHERE ls.school_id=$1) AS whiteboard_pages_retained,
   (SELECT COUNT(*)::int FROM lesson_homework h WHERE h.school_id=$1) AS homework_retained,
   (SELECT COUNT(*)::int FROM homework_submissions WHERE school_id=$1) AS homework_submissions_retained,
   (SELECT COUNT(*)::int FROM assessments WHERE school_id=$1) AS assessments_retained,
   (SELECT COUNT(*)::int FROM assessment_attempts WHERE school_id=$1) AS attempts_retained,
   (SELECT COUNT(*)::int FROM assessment_results WHERE school_id=$1) AS results_retained,
   (SELECT COUNT(*)::int FROM lab_activities WHERE school_id=$1) AS lab_activities_retained,
   (SELECT COUNT(*)::int FROM lab_attempts WHERE school_id=$1) AS lab_attempts_retained`,[school.id]);
  await client.query('COMMIT');
  res.json({school_id:school.id,name:school.name,status:'suspended',removed,retained:retained.rows[0],school_and_accounts_preserved:true,production_action_requires_separate_explicit_confirmation:true});
 }catch(error){
  await client.query('ROLLBACK').catch(()=>{});
  console.error('school_retirement_failed',error);
  res.status(409).json({error:'school_retirement_failed_no_changes_committed',detail:error.code==='23503'?'protected_history_reference_exists':'transaction_rolled_back'});
 }finally{client.release();}
});
async function buildSchoolConversionPreview(client,schoolId,targetType){
 if(!['annex','kindergarten'].includes(targetType))return {error:'invalid_school_type'};
 const desiredStageName=targetType==='kindergarten'?'روضة أطفال':'ملحق دراسي';
 const school=await client.query(`SELECT s.id,s.school_type,ay.academic_year,
  (SELECT COUNT(*)::int FROM school_academic_stages st WHERE st.school_id=s.id AND st.is_active=true) AS active_stage_count,
  (SELECT COUNT(*)::int FROM school_grade_levels g JOIN school_academic_stages st ON st.id=g.stage_id AND st.school_id=g.school_id WHERE g.school_id=s.id AND g.is_active=true AND st.is_active=true) AS active_grade_count,
  (SELECT COUNT(*)::int FROM school_academic_stages st WHERE st.school_id=s.id AND st.name=$2 AND st.is_active=true) AS target_stage_count,
  (SELECT COUNT(*)::int FROM school_grade_levels g JOIN school_academic_stages st ON st.id=g.stage_id AND st.school_id=g.school_id WHERE g.school_id=s.id AND st.name=$2 AND st.is_active=true AND g.name='الوحدة الدراسية' AND g.is_active=true) AS target_grade_count
  FROM schools s LEFT JOIN school_academic_year_settings ay ON ay.school_id=s.id WHERE s.id=$1`,[schoolId,desiredStageName]);
 if(!school.rowCount)return {error:'school_not_found'};
 const current=school.rows[0];
 const conflicts=[];
 const hasTargetStructure=current.active_stage_count===1&&current.active_grade_count===1&&current.target_stage_count===1&&current.target_grade_count===1;
 if(current.school_type===targetType&&hasTargetStructure)conflicts.push('school_already_has_target_type');
 if(!current.academic_year)conflicts.push('current_academic_year_not_configured');
 const year=current.academic_year||'';
 const [enrollments,assignments,books,sessions,unmatchedSessions,duplicates,fingerprint]=await Promise.all([
  client.query("SELECT COUNT(*)::int AS count FROM enrollments WHERE school_id=$1 AND academic_year=$2 AND status='active'",[schoolId,year]),
  client.query("SELECT COUNT(*)::int AS count FROM teacher_assignment_grades ag JOIN teacher_assignments ta ON ta.id=ag.assignment_id AND ta.school_id=$1 AND ta.status='active' WHERE ag.academic_year=$2 AND ag.status='active'",[schoolId,year]),
  client.query("SELECT COUNT(DISTINCT ag.book_id)::int AS count FROM teacher_assignment_grades ag JOIN teacher_assignments ta ON ta.id=ag.assignment_id AND ta.school_id=$1 AND ta.status='active' WHERE ag.academic_year=$2 AND ag.status='active'",[schoolId,year]),
  client.query("SELECT COUNT(*)::int AS count FROM teacher_lesson_sessions s JOIN teacher_assignment_grades ag ON ag.assignment_id=s.assignment_id AND ag.book_id=s.book_id AND ag.grade=s.grade AND ag.grade_level_id IS NOT DISTINCT FROM s.grade_level_id AND ag.section IS NOT DISTINCT FROM s.section AND ag.academic_year=s.academic_year AND (ag.academic_term_id IS NULL OR ag.academic_term_id=s.academic_term_id) AND ag.status='active' JOIN teacher_assignments ta ON ta.id=ag.assignment_id AND ta.school_id=s.school_id AND ta.status='active' WHERE s.school_id=$1 AND s.academic_year=$2",[schoolId,year]),
  client.query("SELECT COUNT(*)::int AS count FROM teacher_lesson_sessions s LEFT JOIN teacher_assignment_grades ag ON ag.assignment_id=s.assignment_id AND ag.book_id=s.book_id AND ag.grade=s.grade AND ag.grade_level_id IS NOT DISTINCT FROM s.grade_level_id AND ag.section IS NOT DISTINCT FROM s.section AND ag.academic_year=s.academic_year AND (ag.academic_term_id IS NULL OR ag.academic_term_id=s.academic_term_id) AND ag.status='active' LEFT JOIN teacher_assignments ta ON ta.id=ag.assignment_id AND ta.school_id=s.school_id AND ta.status='active' WHERE s.school_id=$1 AND s.academic_year=$2 AND ta.id IS NULL",[schoolId,year]),
  client.query("SELECT COUNT(*)::int AS count FROM (SELECT ag.assignment_id,ag.book_id,COALESCE(ag.section,'') AS section FROM teacher_assignment_grades ag JOIN teacher_assignments ta ON ta.id=ag.assignment_id AND ta.school_id=$1 AND ta.status='active' WHERE ag.academic_year=$2 AND ag.status='active' GROUP BY ag.assignment_id,ag.book_id,COALESCE(ag.section,'' ) HAVING COUNT(*)>1) collisions",[schoolId,year]),
  client.query(`SELECT md5(concat_ws('|',
   COALESCE((SELECT string_agg(e.id::text||':'||e.grade||':'||COALESCE(e.grade_level_id::text,'')||':'||COALESCE(e.section,''),',' ORDER BY e.id) FROM enrollments e WHERE e.school_id=$1 AND e.academic_year=$2 AND e.status='active'),''),
   COALESCE((SELECT string_agg(ag.id::text||':'||ag.grade||':'||COALESCE(ag.grade_level_id::text,'')||':'||ag.book_id::text||':'||COALESCE(ag.section,'')||':'||b.grade||':'||COALESCE(b.grade_level_id::text,''),',' ORDER BY ag.id) FROM teacher_assignment_grades ag JOIN teacher_assignments ta ON ta.id=ag.assignment_id AND ta.school_id=$1 AND ta.status='active' JOIN books b ON b.id=ag.book_id AND b.school_id=ta.school_id WHERE ag.academic_year=$2 AND ag.status='active'),''),
   COALESCE((SELECT string_agg(s.id::text||':'||s.assignment_id::text||':'||s.book_id::text||':'||s.grade||':'||COALESCE(s.grade_level_id::text,'')||':'||COALESCE(s.section,'')||':'||s.status,',' ORDER BY s.id) FROM teacher_lesson_sessions s WHERE s.school_id=$1 AND s.academic_year=$2),''),
   COALESCE((SELECT string_agg(st.id::text||':'||st.name||':'||st.is_active::text,',' ORDER BY st.id) FROM school_academic_stages st WHERE st.school_id=$1),''),
   COALESCE((SELECT string_agg(g.id::text||':'||g.stage_id::text||':'||g.name||':'||g.is_active::text,',' ORDER BY g.id) FROM school_grade_levels g WHERE g.school_id=$1),''),
   COALESCE((SELECT string_agg(u.id::text||':'||COALESCE(u.grade,''),',' ORDER BY u.id) FROM users u WHERE u.school_id=$1 AND u.role='student'),'')
  )) AS fingerprint`,[schoolId,year])
 ]);
 if(duplicates.rows[0].count)conflicts.push('duplicate_active_assignment_mappings');
 if(unmatchedSessions.rows[0].count)conflicts.push('unmatched_current_year_lessons');
 return {
  school_id:schoolId,school_type:current.school_type,target_type:targetType,academic_year:year,
  counts:{active_stages:current.active_stage_count,active_grades:current.active_grade_count,active_enrollments:enrollments.rows[0].count,active_assignment_mappings:assignments.rows[0].count,books:books.rows[0].count,current_year_lessons:sessions.rows[0].count,unmatched_current_year_lessons:unmatchedSessions.rows[0].count},
  fingerprint:fingerprint.rows[0].fingerprint,
  conflicts
 };
}
app.post('/api/schools/:id/conversion-preview',auth,allow('super_admin'),async(req,res)=>{
 const targetType=String(req.body?.target_type||'');
 const preview=await buildSchoolConversionPreview(pool,req.params.id,targetType);
 if(preview.error)return res.status(preview.error==='school_not_found'?404:400).json({error:preview.error});
 res.json({...preview,can_convert:preview.conflicts.length===0});
});
app.post('/api/schools/:id/convert',auth,allow('super_admin'),async(req,res)=>{
 const targetType=String(req.body?.target_type||''),expected=req.body?.expected_preview;
 if(!expected||typeof expected!=='object')return res.status(400).json({error:'conversion_preview_confirmation_required'});
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  await client.query('SET TRANSACTION ISOLATION LEVEL SERIALIZABLE');
  const locked=await client.query('SELECT id FROM schools WHERE id=$1 FOR UPDATE',[req.params.id]);
  if(!locked.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'school_not_found'});}
  const preview=await buildSchoolConversionPreview(client,req.params.id,targetType);
  if(preview.error){await client.query('ROLLBACK');return res.status(400).json({error:preview.error});}
  const {can_convert:_ignoredCanConvert,...expectedSnapshot}=expected;
  if(JSON.stringify(expectedSnapshot)!==JSON.stringify(preview)){await client.query('ROLLBACK');return res.status(409).json({error:'conversion_preview_stale',preview});}
  if(preview.conflicts.length){await client.query('ROLLBACK');return res.status(409).json({error:'conversion_conflicts',conflicts:preview.conflicts,preview});}
  const stageName=targetType==='kindergarten'?'روضة أطفال':'ملحق دراسي';
  await persistAcademicStages(client,req.params.id,[{name:stageName,grades:['الوحدة الدراسية']}]);
  const target=await client.query("SELECT g.id FROM school_grade_levels g JOIN school_academic_stages s ON s.id=g.stage_id AND s.school_id=g.school_id WHERE g.school_id=$1 AND s.name=$2 AND g.name='الوحدة الدراسية' AND g.is_active=true AND s.is_active=true",[req.params.id,stageName]);
  if(!target.rowCount)throw new Error('conversion_target_unit_creation_failed');
  const targetLevelId=target.rows[0].id,year=preview.academic_year;
  await client.query(`UPDATE teacher_lesson_sessions s SET grade='الوحدة الدراسية',grade_level_id=$3,updated_at=now()
   FROM teacher_assignment_grades ag JOIN teacher_assignments ta ON ta.id=ag.assignment_id AND ta.school_id=$1 AND ta.status='active'
   WHERE s.school_id=$1 AND s.academic_year=$2 AND ag.academic_year=$2 AND ag.status='active'
    AND s.assignment_id=ag.assignment_id AND s.book_id=ag.book_id AND s.grade=ag.grade
    AND s.grade_level_id IS NOT DISTINCT FROM ag.grade_level_id AND s.section IS NOT DISTINCT FROM ag.section`,
   [req.params.id,year,targetLevelId]);
  await client.query(`UPDATE books b SET grade='الوحدة الدراسية',grade_level_id=$3
   WHERE b.school_id=$1 AND b.id IN (
    SELECT DISTINCT ag.book_id FROM teacher_assignment_grades ag
    JOIN teacher_assignments ta ON ta.id=ag.assignment_id AND ta.school_id=$1 AND ta.status='active'
    WHERE ag.academic_year=$2 AND ag.status='active'
   )`,[req.params.id,year,targetLevelId]);
  await client.query(`UPDATE enrollments SET grade='الوحدة الدراسية',stage_name=$3,grade_level_id=$4
   WHERE school_id=$1 AND academic_year=$2 AND status='active'`,[req.params.id,year,stageName,targetLevelId]);
  await client.query(`UPDATE users u SET grade='الوحدة الدراسية'
   FROM enrollments e WHERE e.school_id=$1 AND e.academic_year=$2 AND e.status='active'
    AND e.student_id=u.id AND u.school_id=e.school_id AND u.role='student'`,[req.params.id,year]);
  await client.query(`UPDATE teacher_assignment_grades ag SET grade='الوحدة الدراسية',grade_level_id=$3
   FROM teacher_assignments ta WHERE ta.id=ag.assignment_id AND ta.school_id=$1 AND ta.status='active'
    AND ag.academic_year=$2 AND ag.status='active'`,[req.params.id,year,targetLevelId]);
  await client.query('UPDATE schools SET school_type=$2 WHERE id=$1',[req.params.id,targetType]);
  await client.query('COMMIT');
  res.json({ok:true,school_id:req.params.id,school_type:targetType,academic_year:year,stage_name:stageName,grade:'الوحدة الدراسية',counts:preview.counts,historical_assessments_unchanged:true});
 }catch(e){
  await client.query('ROLLBACK');
  console.error('school_conversion_failed',e);
  res.status(409).json({error:e.message==='conversion_target_unit_creation_failed'?e.message:'school_conversion_failed'});
 }finally{client.release();}
});
app.post('/api/schools',auth,allow('super_admin'),async(req,res)=>{
 const {name,admin_full_name,admin_login_id}=req.body||{};
 if(typeof name!=='string'||!name.trim())return res.status(400).json({error:'name_required'});
 const schoolName=name.trim();
 const hasConfiguredStages=Array.isArray(req.body?.stages)&&req.body.stages.length>0;
 const hasExplicitSchoolType=typeof req.body?.school_type==='string';
 const requestedType=hasExplicitSchoolType?req.body.school_type:(hasConfiguredStages?'custom':'annex');
 const schoolType=requestedType;
 if(!['annex','kindergarten','custom'].includes(schoolType))return res.status(400).json({error:'invalid_school_type'});
 if(schoolType==='custom'&&!hasConfiguredStages)return res.status(400).json({error:'custom_academic_structure_required'});
 if(schoolType==='annex'&&hasConfiguredStages)return res.status(400).json({error:'annex_has_single_default_unit'});
 let stages;
 try{
  stages=cleanAcademicStages(hasConfiguredStages?req.body.stages:[
   {name:schoolType==='kindergarten'?'روضة أطفال':'ملحق دراسي',grades:['الوحدة الدراسية']}
  ]);
 }catch(e){return res.status(400).json({error:e.message});}
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const r=await client.query('INSERT INTO schools(name,school_type) VALUES($1,$2) RETURNING *',[schoolName,schoolType]);
  await client.query("INSERT INTO school_academic_year_settings(school_id,academic_year) VALUES($1,'2026-2027')",[r.rows[0].id]);
  await persistAcademicStages(client,r.rows[0].id,stages);
  let school_admin=null;
  if(admin_full_name&&admin_login_id){
   const temporary_pin=pin(),hash=await bcrypt.hash(temporary_pin,12);
   const u=await client.query("INSERT INTO users(school_id,full_name,login_id,password_hash,role,must_change_password) VALUES($1,$2,$3,$4,'school_admin',true) RETURNING id,school_id,full_name,login_id,role",[r.rows[0].id,admin_full_name,admin_login_id,hash]);
   school_admin={...u.rows[0],temporary_pin};
  }
  await client.query('COMMIT');
  res.status(201).json({school:r.rows[0],school_admin,academic_structure:stages});
 }catch(e){await client.query('ROLLBACK');console.error('school_creation_failed',e);res.status(409).json({error:'school_or_admin_creation_failed'});}
 finally{client.release();}
});
app.post('/api/users',auth,allow('super_admin','school_admin'),async(req,res)=>{
 const {full_name,login_id,role,grade,section,academic_year,grade_level_id}=req.body||{};
 if(!full_name||!login_id||!['school_admin','teacher','student'].includes(role))return res.status(400).json({error:'invalid_user'});
 const school_id=req.user.role==='super_admin'?req.body.school_id:req.user.school_id;
 if(!school_id)return res.status(400).json({error:'school_required'});
 if(req.user.role==='school_admin'&&role==='school_admin')return res.status(403).json({error:'forbidden'});
 const temporary_pin=pin(),hash=await bcrypt.hash(temporary_pin,12),client=await pool.connect();
 try{
  await client.query('BEGIN');
  const yearResult=await client.query('SELECT academic_year FROM school_academic_year_settings WHERE school_id=$1',[school_id]);
  const currentAcademicYear=yearResult.rows[0]?.academic_year||'2026-2027';
  let level=null;
  if(role==='student'&&grade){
   if(grade_level_id){
    const found=await client.query('SELECT g.id,g.name,s.name AS stage_name FROM school_grade_levels g JOIN school_academic_stages s ON s.id=g.stage_id AND s.school_id=g.school_id WHERE g.id=$1 AND g.school_id=$2 AND g.is_active=true AND s.is_active=true',[grade_level_id,school_id]);
    if(!found.rowCount||String(found.rows[0].name)!==String(grade)){await client.query('ROLLBACK');return res.status(400).json({error:'invalid_grade_level'});}
    level=found.rows[0];
   }else{
    const found=await client.query('SELECT g.id,g.name,s.name AS stage_name FROM school_grade_levels g JOIN school_academic_stages s ON s.id=g.stage_id AND s.school_id=g.school_id WHERE g.school_id=$1 AND lower(trim(g.name))=lower(trim($2)) AND g.is_active=true AND s.is_active=true',[school_id,grade]);
    if(found.rowCount>1){await client.query('ROLLBACK');return res.status(400).json({error:'grade_level_required_for_repeated_grade_name'});}
    if(found.rowCount===1)level=found.rows[0];
   }
  }
  const r=await client.query('INSERT INTO users(school_id,full_name,login_id,password_hash,role,grade,section,must_change_password) VALUES($1,$2,$3,$4,$5,$6,$7,true) RETURNING id,school_id,full_name,login_id,role,grade,section',[school_id,full_name,login_id,hash,role,grade||null,section||null]);
  if(role==='student'&&grade)await client.query('INSERT INTO enrollments(school_id,student_id,grade,section,academic_year,stage_name,grade_level_id) VALUES($1,$2,$3,$4,$5,$6,$7)',[school_id,r.rows[0].id,grade,section||null,academic_year||currentAcademicYear,level?.stage_name||null,level?.id||null]);
  const school=await client.query('SELECT name FROM schools WHERE id=$1',[school_id]);
  await client.query('COMMIT');
  res.status(201).json({...r.rows[0],school_name:school.rows[0]?.name,temporary_pin,notice:'اعرض الرمز مرة واحدة واطبع البطاقة الآن'});
 }catch(e){await client.query('ROLLBACK');res.status(409).json({error:'login_id_already_exists_or_invalid'});}finally{client.release();}
});
app.post('/api/users/import-csv',auth,allow('school_admin'),async(req,res)=>{
 const {csv,rows:inputRows,role='student'}=req.body||{};
 if(!['student','teacher'].includes(role))return res.status(400).json({error:'invalid_import_role'});
 let rows=[];
 if(Array.isArray(inputRows)){
  if(inputRows.length>2000)return res.status(400).json({error:'import_limit_exceeded'});
  rows=inputRows.map(row=>({full_name:String(row?.full_name??'').trim(),login_id:String(row?.login_id??'').trim(),grade:String(row?.grade??'').trim(),section:String(row?.section??'').trim(),stage_name:String(row?.stage_name??'').trim()})).filter(row=>row.full_name&&row.login_id);
  if(rows.some(row=>row.full_name.length>200||row.login_id.length>120||row.grade.length>100||row.section.length>100||row.stage_name.length>100))return res.status(400).json({error:'import_field_too_long'});
 }else if(typeof csv==='string'&&csv.trim()){
  const lines=csv.split(/\r?\n/).map(x=>x.trim()).filter(Boolean);
  rows=lines.slice(1).map(line=>{const [full_name,login_id,grade,section,stage_name]=line.split(',').map(x=>x.trim());return {full_name,login_id,grade,section,stage_name};}).filter(x=>x.full_name&&x.login_id);
 }else return res.status(400).json({error:'import_file_or_rows_required'});
 if(!rows.length)return res.status(400).json({error:'no_valid_rows'});
 const yearResult=role==='student'?await q('SELECT academic_year FROM school_academic_year_settings WHERE school_id=$1',[req.user.school_id]):{rows:[]};
 const schoolResult=await q('SELECT name FROM schools WHERE id=$1',[req.user.school_id]);
 const schoolName=schoolResult.rows[0]?.name||'';
 const currentAcademicYear=yearResult.rows[0]?.academic_year||'2026-2027',created=[],failed=[];
 for(const row of rows){
  const temporary_pin=pin(),hash=await bcrypt.hash(temporary_pin,12),client=await pool.connect();
  try{
   await client.query('BEGIN');let level=null;
   if(role==='student'&&row.grade){
    const levels=await client.query(`SELECT g.id,g.name,s.name AS stage_name FROM school_grade_levels g JOIN school_academic_stages s ON s.id=g.stage_id AND s.school_id=g.school_id WHERE g.school_id=$1 AND lower(trim(g.name))=lower(trim($2)) AND ($3::text IS NULL OR lower(trim(s.name))=lower(trim($3))) AND g.is_active=true AND s.is_active=true`,[req.user.school_id,row.grade,row.stage_name||null]);
    if(levels.rowCount>1)throw Object.assign(new Error('stage_required_for_repeated_grade'),{code:'AMBIGUOUS_GRADE'});
    if(levels.rowCount===1)level=levels.rows[0];
   }
   const grade=role==='student'?(row.grade||null):null,section=role==='student'?(row.section||null):null;
   const r=await client.query("INSERT INTO users(school_id,full_name,login_id,password_hash,role,grade,section,must_change_password) VALUES($1,$2,$3,$4,$5,$6,$7,true) RETURNING id,full_name,login_id,role,grade,section",[req.user.school_id,row.full_name,row.login_id,hash,role,grade,section]);
   if(role==='student'&&row.grade)await client.query('INSERT INTO enrollments(school_id,student_id,grade,section,academic_year,status,stage_name,grade_level_id) VALUES($1,$2,$3,$4,$5,\'active\',$6,$7)',[req.user.school_id,r.rows[0].id,row.grade,row.section||null,currentAcademicYear,level?.stage_name||null,level?.id||null]);
   await client.query('COMMIT');created.push({...r.rows[0],temporary_pin});
  }catch(e){await client.query('ROLLBACK');failed.push({login_id:row.login_id,reason:e.code==='AMBIGUOUS_GRADE'?'stage_required_for_repeated_grade':'duplicate_or_invalid'});}
  finally{client.release();}
 }
 res.status(201).json({role,school_name:schoolName,created,failed,created_count:created.length,failed_count:failed.length});
});
app.get('/api/admin/academic-year',auth,allow('school_admin'),async(req,res)=>{const r=await q('SELECT academic_year,updated_at FROM school_academic_year_settings WHERE school_id=$1',[req.user.school_id]);if(!r.rowCount)return res.status(404).json({error:'academic_year_not_configured'});res.json(r.rows[0]);});
app.put('/api/admin/academic-year',auth,allow('school_admin'),async(req,res)=>{const year=typeof req.body?.academic_year==='string'?req.body.academic_year.trim():'';const m=year.match(/^(\d{4})-(\d{4})$/);if(!m||Number(m[2])!==Number(m[1])+1)return res.status(400).json({error:'invalid_academic_year'});const client=await pool.connect();try{await client.query('BEGIN');const pending=await client.query("SELECT COUNT(*)::int AS count FROM enrollments WHERE school_id=$1 AND status='active' AND academic_year<>$2",[req.user.school_id,year]);if(pending.rows[0].count>0){await client.query('ROLLBACK');return res.status(409).json({error:'students_need_year_transition',remaining_count:pending.rows[0].count});}const saved=await client.query("INSERT INTO school_academic_year_settings(school_id,academic_year,updated_by,updated_at) VALUES($1,$2,$3,now()) ON CONFLICT(school_id) DO UPDATE SET academic_year=EXCLUDED.academic_year,updated_by=EXCLUDED.updated_by,updated_at=now() RETURNING academic_year,updated_at",[req.user.school_id,year,req.user.sub]);await client.query('COMMIT');res.json(saved.rows[0]);}catch(e){await client.query('ROLLBACK');console.error(e);res.status(500).json({error:'academic_year_update_failed'});}finally{client.release();}});
app.get('/api/admin/academic-terms',auth,allow('school_admin'),async(req,res)=>{
 const year=String(req.query.academic_year||'').trim();
 if(year&&!/^\d{4}-\d{4}$/.test(year))return res.status(400).json({error:'invalid_academic_year'});
 const current=await q('SELECT academic_year FROM school_academic_year_settings WHERE school_id=$1',[req.user.school_id]);
 const selectedYear=year||current.rows[0]?.academic_year;
 if(!selectedYear)return res.status(409).json({error:'academic_year_not_configured'});
 const rows=await q(`SELECT t.*,
  (SELECT count(*)::int FROM teacher_lesson_sessions s WHERE s.school_id=t.school_id AND s.academic_year=t.academic_year AND s.academic_term_id=t.id) AS lesson_count,
  (SELECT count(*)::int FROM assessments a WHERE a.school_id=t.school_id AND a.academic_year=t.academic_year AND a.academic_term_id=t.id) AS assessment_count
  FROM school_academic_terms t WHERE t.school_id=$1 AND t.academic_year=$2
  ORDER BY t.term_order,t.created_at,t.name`,[req.user.school_id,selectedYear]);
 res.json({academic_year:selectedYear,terms:rows.rows});
});
app.get('/api/super-admin/academic-term-templates',auth,allow('super_admin'),async(_req,res)=>{
 const rows=await q('SELECT id,name,term_order,is_active,created_at,updated_at FROM academic_term_templates ORDER BY term_order,id');
 res.json({templates:rows.rows});
});
app.post('/api/super-admin/academic-term-templates',auth,allow('super_admin'),async(req,res)=>{
 const name=typeof req.body?.name==='string'?req.body.name.trim():'';
 const order=Number(req.body?.term_order??1);
 if(!name||name.length>80||!Number.isInteger(order)||order<1||order>20)return res.status(400).json({error:'invalid_academic_term_template'});
 try{
  const saved=await q('INSERT INTO academic_term_templates(name,term_order) VALUES($1,$2) RETURNING id,name,term_order,is_active',[name,order]);
  res.status(201).json(saved.rows[0]);
 }catch(e){if(e.code==='23505')return res.status(409).json({error:'academic_term_template_duplicate_name_or_order'});throw e;}
});
app.patch('/api/super-admin/academic-term-templates/:id',auth,allow('super_admin'),async(req,res)=>{
 const name=typeof req.body?.name==='string'?req.body.name.trim():null;
 const order=req.body?.term_order===undefined?null:Number(req.body.term_order);
 const active=req.body?.is_active===undefined?null:req.body.is_active;
 if(name!==null&&(!name||name.length>80))return res.status(400).json({error:'invalid_academic_term_template_name'});
 if(order!==null&&(!Number.isInteger(order)||order<1||order>20))return res.status(400).json({error:'invalid_academic_term_template_order'});
 if(active!==null&&typeof active!=='boolean')return res.status(400).json({error:'invalid_academic_term_template_status'});
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const locked=await client.query('SELECT id,term_order FROM academic_term_templates ORDER BY id FOR UPDATE');
  const current=locked.rows.find(row=>row.id===req.params.id);
  if(!current){await client.query('ROLLBACK');return res.status(404).json({error:'academic_term_template_not_found'});}
  if(order!==null&&order!==current.term_order){
   await client.query('SET CONSTRAINTS uq_academic_term_templates_order DEFERRED');
   const conflict=locked.rows.find(row=>row.id!==req.params.id&&row.term_order===order);
   if(conflict){
    await client.query('UPDATE academic_term_templates SET term_order=$1,updated_at=now() WHERE id=$2',[current.term_order,conflict.id]);
   }
  }
  const saved=await client.query(`UPDATE academic_term_templates SET name=COALESCE($1,name),term_order=COALESCE($2,term_order),is_active=COALESCE($3,is_active),updated_at=now() WHERE id=$4 RETURNING id,name,term_order,is_active,updated_at`,[name,order,active,req.params.id]);
  await client.query('COMMIT');
  res.json(saved.rows[0]);
 }catch(e){
  await client.query('ROLLBACK').catch(()=>{});
  if(e.code==='23505')return res.status(409).json({error:'academic_term_template_duplicate_name_or_order'});
  throw e;
 }finally{client.release();}
});
app.get('/api/admin/academic-terms/templates',auth,allow('school_admin'),async(_req,res)=>{
 const rows=await q('SELECT name,term_order FROM academic_term_templates WHERE is_active=true ORDER BY term_order,id');
 res.json(rows.rows);
});

app.post('/api/admin/academic-terms',auth,allow('school_admin'),async(req,res)=>{
 const name=typeof req.body?.name==='string'?req.body.name.trim():'';
 const order=Number(req.body?.term_order??1);
 if(!name||name.length>80||!Number.isInteger(order)||order<1||order>20)return res.status(400).json({error:'invalid_academic_term'});
 const template=await q('SELECT name,term_order FROM academic_term_templates WHERE is_active=true AND name=$1 AND term_order=$2',[name,order]);
 if(!template.rowCount)return res.status(400).json({error:'academic_term_template_not_available'});
 const year=await q('SELECT academic_year FROM school_academic_year_settings WHERE school_id=$1',[req.user.school_id]);
 if(!year.rowCount)return res.status(409).json({error:'academic_year_not_configured'});
 try{
  const saved=await q(`INSERT INTO school_academic_terms(school_id,academic_year,name,term_order,created_by)
   VALUES($1,$2,$3,$4,$5) RETURNING *`,[req.user.school_id,year.rows[0].academic_year,name,order,req.user.sub]);
  res.status(201).json(saved.rows[0]);
 }catch(e){if(e.code==='23505')return res.status(409).json({error:'academic_term_already_exists'});throw e;}
});
app.patch('/api/admin/academic-terms/:id/close',auth,allow('school_admin'),async(req,res)=>{
 const saved=await q(`UPDATE school_academic_terms SET status='closed',closed_by=$1,closed_at=now(),updated_at=now()
  WHERE id=$2 AND school_id=$3 AND status='open' RETURNING *`,[req.user.sub,req.params.id,req.user.school_id]);
 if(!saved.rowCount)return res.status(404).json({error:'open_academic_term_not_found'});
 res.json(saved.rows[0]);
});
app.patch('/api/admin/academic-terms/:id/reopen',auth,allow('super_admin'),async(req,res)=>{
 const schoolId=String(req.body?.school_id||'').trim();
 if(!schoolId)return res.status(400).json({error:'school_id_required'});
 const saved=await q(`UPDATE school_academic_terms SET status='open',closed_by=NULL,closed_at=NULL,updated_at=now()
  WHERE id=$1 AND school_id=$2 AND status='closed' RETURNING *`,[req.params.id,schoolId]);
 if(!saved.rowCount)return res.status(404).json({error:'closed_academic_term_not_found'});
 res.json(saved.rows[0]);
});
app.get('/api/teacher/academic-terms',auth,allow('teacher'),async(req,res)=>{
 const r=await q(`SELECT t.id,t.name,t.academic_year,t.term_order FROM school_academic_terms t
  JOIN school_academic_year_settings ay ON ay.school_id=t.school_id AND ay.academic_year=t.academic_year
  WHERE t.school_id=$1 AND t.status='open' ORDER BY t.term_order,t.created_at,t.name`,[req.user.school_id]);
 res.json(r.rows);
});
function cleanAcademicStages(stages){
 if(!Array.isArray(stages)||!stages.length||stages.length>20)throw new Error('academic_structure_required');
 const clean=[],stageNames=new Set();
 for(const item of stages){
  if(typeof item?.name!=='string'||!item.name.trim()||item.name.trim().length>100||!Array.isArray(item.grades)||!item.grades.length||item.grades.length>30)throw new Error('invalid_stage_or_grades');
  const name=item.name.trim();
  if(stageNames.has(name))throw new Error('duplicate_stage_name');
  stageNames.add(name);
  const grades=item.grades.map(g=>typeof g==='string'?g.trim():String(g?.name||'').trim());
  if(grades.some(g=>!g||g.length>100)||new Set(grades).size!==grades.length)throw new Error('invalid_or_duplicate_grade');
  clean.push({name,grades});
 }
 return clean;
}
async function persistAcademicStages(client,schoolId,stages){
 await client.query('UPDATE school_academic_stages SET is_active=false WHERE school_id=$1',[schoolId]);
 await client.query('UPDATE school_grade_levels SET is_active=false WHERE school_id=$1',[schoolId]);
 for(let i=0;i<stages.length;i++){
  const stage=stages[i];
  const sr=await client.query(`INSERT INTO school_academic_stages(school_id,name,position,is_active) VALUES($1,$2,$3,true) ON CONFLICT(school_id,name) DO UPDATE SET position=EXCLUDED.position,is_active=true RETURNING id`,[schoolId,stage.name,i]);
  for(let j=0;j<stage.grades.length;j++){
   await client.query(`INSERT INTO school_grade_levels(school_id,stage_id,name,position,is_active) VALUES($1,$2,$3,$4,true) ON CONFLICT(stage_id,name) DO UPDATE SET position=EXCLUDED.position,is_active=true`,[schoolId,sr.rows[0].id,stage.grades[j],j]);
  }
 }
}
app.get('/api/super-admin/schools/:id/academic-structure',auth,allow('super_admin'),async(req,res)=>{const school=await q('SELECT id,school_type FROM schools WHERE id=$1',[req.params.id]);if(!school.rowCount)return res.status(404).json({error:'school_not_found'});const r=await q(`SELECT s.id AS stage_id,s.name AS stage_name,s.position AS stage_position,g.id AS grade_id,g.name AS grade_name,g.position AS grade_position FROM school_academic_stages s LEFT JOIN school_grade_levels g ON g.stage_id=s.id AND g.school_id=s.school_id AND g.is_active=true WHERE s.school_id=$1 AND s.is_active=true ORDER BY s.position,s.name,g.position,g.name`,[req.params.id]);const stages=[];for(const row of r.rows){let stage=stages.find(x=>x.id===row.stage_id);if(!stage){stage={id:row.stage_id,name:row.stage_name,position:row.stage_position,grades:[]};stages.push(stage);}if(row.grade_id)stage.grades.push({id:row.grade_id,name:row.grade_name,position:row.grade_position});}res.json({school_id:school.rows[0].id,school_type:school.rows[0].school_type,stages});});
app.get('/api/admin/academic-structure',auth,allow('school_admin'),async(req,res)=>{const r=await q(`SELECT s.id AS stage_id,s.name AS stage_name,s.position AS stage_position,g.id AS grade_id,g.name AS grade_name,g.position AS grade_position FROM school_academic_stages s LEFT JOIN school_grade_levels g ON g.stage_id=s.id AND g.school_id=s.school_id AND g.is_active=true WHERE s.school_id=$1 AND s.is_active=true ORDER BY s.position,s.name,g.position,g.name`,[req.user.school_id]);const stages=[];for(const row of r.rows){let stage=stages.find(x=>x.id===row.stage_id);if(!stage){stage={id:row.stage_id,name:row.stage_name,position:row.stage_position,grades:[]};stages.push(stage);}if(row.grade_id)stage.grades.push({id:row.grade_id,name:row.grade_name,position:row.grade_position});}res.json({stages});});
app.put('/api/admin/academic-structure',auth,allow('super_admin'),async(req,res)=>{
 const schoolId=typeof req.body?.school_id==='string'?req.body.school_id.trim():'';
 if(!schoolId)return res.status(400).json({error:'school_required'});
 let clean;
 try{clean=cleanAcademicStages(req.body?.stages);}catch(e){return res.status(400).json({error:e.message});}
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const school=await client.query('SELECT id,school_type FROM schools WHERE id=$1 FOR UPDATE',[schoolId]);
  if(!school.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'school_not_found'});}
  if(school.rows[0].school_type==='annex'){
   await client.query('ROLLBACK');
   return res.status(409).json({error:'annex_structure_locked'});
  }
  await persistAcademicStages(client,schoolId,clean);
  await client.query('COMMIT');
  const result=await q(`SELECT s.id AS stage_id,s.name AS stage_name,s.position AS stage_position,g.id AS grade_id,g.name AS grade_name,g.position AS grade_position FROM school_academic_stages s LEFT JOIN school_grade_levels g ON g.stage_id=s.id AND g.school_id=s.school_id AND g.is_active=true WHERE s.school_id=$1 AND s.is_active=true ORDER BY s.position,s.name,g.position,g.name`,[schoolId]);
  const output=[];
  for(const row of result.rows){let stage=output.find(x=>x.id===row.stage_id);if(!stage){stage={id:row.stage_id,name:row.stage_name,position:row.stage_position,grades:[]};output.push(stage);}if(row.grade_id)stage.grades.push({id:row.grade_id,name:row.grade_name,position:row.grade_position});}
  res.json({stages:output});
 }catch(e){await client.query('ROLLBACK');console.error(e);res.status(500).json({error:'academic_structure_save_failed'});}
 finally{client.release();}
});
app.get('/api/admin/students/promotion-roster',auth,allow('school_admin'),async(req,res)=>{const academic_year=String(req.query.academic_year||'').trim();if(!academic_year)return res.status(400).json({error:'academic_year_required'});const r=await q(`SELECT u.id,u.full_name,u.login_id,u.is_active,e.grade,e.grade_level_id,e.stage_name,e.section,e.academic_year FROM enrollments e JOIN users u ON u.id=e.student_id AND u.school_id=e.school_id AND u.role='student' WHERE e.school_id=$1 AND e.academic_year=$2 AND e.status='active' ORDER BY e.grade,e.section,u.full_name`,[req.user.school_id,academic_year]);res.json(r.rows)});
app.post('/api/admin/students/promote',auth,allow('school_admin'),async(req,res)=>{const {from_academic_year,to_academic_year,decisions}=req.body||{};if(typeof from_academic_year!=='string'||typeof to_academic_year!=='string'||!/^\d{4}-\d{4}$/.test(from_academic_year)||!/^\d{4}-\d{4}$/.test(to_academic_year)||Number(to_academic_year.slice(0,4))!==Number(from_academic_year.slice(0,4))+1||Number(to_academic_year.slice(5))!==Number(to_academic_year.slice(0,4))+1||!Array.isArray(decisions)||!decisions.length)return res.status(400).json({error:'invalid_promotion_request'});const ids=decisions.map(x=>x?.student_id);if(ids.some(x=>typeof x!=='string')||new Set(ids).size!==ids.length||decisions.some(x=>typeof x?.grade!=='string'||!x.grade.trim()))return res.status(400).json({error:'invalid_student_decisions'});const client=await pool.connect();try{await client.query('BEGIN');const yearLock=await client.query('SELECT academic_year FROM school_academic_year_settings WHERE school_id=$1 FOR UPDATE',[req.user.school_id]);if(!yearLock.rowCount||yearLock.rows[0].academic_year!==from_academic_year){await client.query('ROLLBACK');return res.status(409).json({error:'from_year_must_match_school_current_year',current_academic_year:yearLock.rows[0]?.academic_year||null});}for(const decision of decisions){const current=await client.query(`SELECT u.id,e.id AS enrollment_id,e.grade,e.section FROM users u JOIN enrollments e ON e.student_id=u.id AND e.school_id=u.school_id WHERE u.id=$1 AND u.school_id=$2 AND u.role='student' AND e.academic_year=$3 AND e.status='active' FOR UPDATE OF u,e`,[decision.student_id,req.user.school_id,from_academic_year]);if(!current.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'student_or_active_enrollment_not_found',student_id:decision.student_id});}const exists=await client.query('SELECT 1 FROM enrollments WHERE school_id=$1 AND student_id=$2 AND academic_year=$3',[req.user.school_id,decision.student_id,to_academic_year]);if(exists.rowCount){await client.query('ROLLBACK');return res.status(409).json({error:'target_academic_year_enrollment_exists',student_id:decision.student_id});}let configuredGrade;if(decision.grade_level_id){configuredGrade=await client.query('SELECT g.id,g.name,s.name AS stage_name FROM school_grade_levels g JOIN school_academic_stages s ON s.id=g.stage_id AND s.school_id=g.school_id WHERE g.id=$1 AND g.school_id=$2 AND g.is_active=true AND s.is_active=true',[decision.grade_level_id,req.user.school_id]);}else{configuredGrade=await client.query('SELECT g.id,g.name,s.name AS stage_name FROM school_grade_levels g JOIN school_academic_stages s ON s.id=g.stage_id AND s.school_id=g.school_id WHERE g.school_id=$1 AND lower(trim(g.name))=lower(trim($2)) AND g.is_active=true AND s.is_active=true',[req.user.school_id,decision.grade.trim()]);if(configuredGrade.rowCount>1){await client.query('ROLLBACK');return res.status(400).json({error:'grade_level_required_for_repeated_grade_name',student_id:decision.student_id});}}if(!configuredGrade.rowCount||String(configuredGrade.rows[0].name)!==decision.grade.trim()){await client.query('ROLLBACK');return res.status(400).json({error:'target_grade_not_configured',student_id:decision.student_id});}const targetLevel=configuredGrade.rows[0];const section=typeof decision.section==='string'&&decision.section.trim()?decision.section.trim():null;await client.query("UPDATE enrollments SET status='completed' WHERE id=$1",[current.rows[0].enrollment_id]);await client.query("INSERT INTO enrollments(school_id,student_id,grade,section,academic_year,status,stage_name,grade_level_id) VALUES($1,$2,$3,$4,$5,'active',$6,$7)",[req.user.school_id,decision.student_id,decision.grade.trim(),section,to_academic_year,targetLevel.stage_name,targetLevel.id]);await client.query('UPDATE users SET grade=$1,section=$2 WHERE id=$3 AND school_id=$4',[decision.grade.trim(),section,decision.student_id,req.user.school_id]);}const remaining=await client.query("SELECT COUNT(*)::int AS count FROM enrollments WHERE school_id=$1 AND academic_year<>$2 AND status='active'",[req.user.school_id,to_academic_year]);if(remaining.rows[0].count>0){await client.query('ROLLBACK');return res.status(409).json({error:'all_students_must_be_processed',remaining_count:remaining.rows[0].count});}await client.query('UPDATE school_academic_year_settings SET academic_year=$2,updated_by=$3,updated_at=now() WHERE school_id=$1',[req.user.school_id,to_academic_year,req.user.sub]);await client.query('COMMIT');res.json({ok:true,promoted_count:decisions.length,from_academic_year,to_academic_year,remaining_in_source_year:remaining.rows[0].count,current_academic_year:remaining.rows[0].count===0?to_academic_year:from_academic_year});
}catch(e){await client.query('ROLLBACK');console.error(e);res.status(500).json({error:'student_promotion_failed'});}finally{client.release()}});

app.get('/api/admin/students/:id/academic-history',auth,allow('school_admin'),async(req,res)=>{const r=await q("SELECT e.grade,e.section,e.academic_year,e.status,e.stage_name FROM enrollments e JOIN users u ON u.id=e.student_id AND u.school_id=e.school_id AND u.role='student' WHERE e.student_id=$1 AND e.school_id=$2 ORDER BY e.academic_year DESC",[req.params.id,req.user.school_id]);if(!r.rowCount)return res.status(404).json({error:'student_history_not_found'});res.json({history:r.rows});});
app.get('/api/student/academic-history',auth,allow('student'),async(req,res)=>{const r=await q("SELECT grade,section,academic_year,status,stage_name FROM enrollments WHERE student_id=$1 AND school_id=$2 ORDER BY academic_year DESC",[req.user.sub,req.user.school_id]);res.json({history:r.rows});});
app.post('/api/users/:id/reset-pin',auth,allow('super_admin','school_admin'),async(req,res)=>{const temporary_pin=pin(),hash=await bcrypt.hash(temporary_pin,12);const r=await q("UPDATE users SET password_hash=$1,must_change_password=true WHERE id=$2 AND ($3='super_admin' OR (school_id=$4 AND role IN ('teacher','student'))) RETURNING id",[hash,req.params.id,req.user.role,req.user.school_id]);if(!r.rowCount)return res.status(404).json({error:'not_found'});res.json({temporary_pin})});

app.get('/api/books',auth,async(req,res)=>{if(req.user.role==='super_admin')return res.json([]);const r=await q(`SELECT DISTINCT b.*,u.id AS active_unit_id,u.title AS active_unit_title,s.teacher_guidance FROM books b LEFT JOIN teacher_assignment_grades ag ON ag.book_id=b.id AND ag.status='active' AND ag.grade=$4 AND ag.section IS NOT DISTINCT FROM $5 AND ($3<>'student' OR ag.academic_year=(SELECT academic_year FROM school_academic_year_settings WHERE school_id=$1)) LEFT JOIN teacher_assignments ta ON ta.id=ag.assignment_id AND ta.school_id=$1 AND ta.status='active' AND (($3='teacher' AND ta.teacher_id=$2) OR $3='student') LEFT JOIN school_curriculum_settings s ON s.book_id=b.id AND s.school_id=$1 AND (($3='teacher' AND s.teacher_id=$2) OR ($3='student' AND s.teacher_id=ta.teacher_id)) LEFT JOIN units u ON u.id=s.active_unit_id WHERE b.school_id=$1 AND ($3='school_admin' OR ta.id IS NOT NULL) AND ($3<>'student' OR EXISTS(SELECT 1 FROM users su JOIN enrollments en ON en.school_id=su.school_id AND en.student_id=su.id AND en.grade=ag.grade AND (ag.grade_level_id IS NULL OR en.grade_level_id=ag.grade_level_id) AND en.section IS NOT DISTINCT FROM ag.section AND en.academic_year=ag.academic_year AND en.status='active' WHERE su.id=$2 AND su.school_id=$1 AND su.role='student' AND su.is_active=true AND su.grade=$4 AND su.section IS NOT DISTINCT FROM $5)) ORDER BY b.subject,b.grade,b.title`,[req.user.school_id,req.user.sub,req.user.role,req.user.grade||'',req.user.section||null]);res.json(r.rows)});
app.get('/api/books/:id/units',auth,async(req,res)=>{if(req.user.role==='super_admin')return res.status(403).json({error:'school_required'});const a=await q(`SELECT 1 FROM books b WHERE b.id=$1 AND b.school_id=$2 AND ($3='school_admin' OR EXISTS(SELECT 1 FROM teacher_assignment_grades ag JOIN teacher_assignments ta ON ta.id=ag.assignment_id WHERE ag.book_id=b.id AND ag.status='active' AND ($3<>'student' OR ag.academic_year=(SELECT academic_year FROM school_academic_year_settings WHERE school_id=$2)) AND ta.school_id=$2 AND ta.status='active' AND (($3='teacher' AND ta.teacher_id=$4) OR ($3='student' AND ag.grade=$5 AND ag.section IS NOT DISTINCT FROM $6 AND EXISTS(SELECT 1 FROM users su JOIN enrollments en ON en.school_id=su.school_id AND en.student_id=su.id AND en.grade=ag.grade AND (ag.grade_level_id IS NULL OR en.grade_level_id=ag.grade_level_id) AND en.section IS NOT DISTINCT FROM ag.section AND en.academic_year=ag.academic_year AND en.status='active' WHERE su.id=$4 AND su.school_id=$2 AND su.role='student' AND su.is_active=true AND su.grade=$5 AND su.section IS NOT DISTINCT FROM $6)))))`,[req.params.id,req.user.school_id,req.user.role,req.user.sub,req.user.grade||'',req.user.section||null]);if(!a.rowCount)return res.status(403).json({error:'book_not_available'});const r=await q('SELECT id,book_id,unit_number,title FROM units WHERE book_id=$1 ORDER BY unit_number',[req.params.id]);res.json(r.rows)});
app.post('/api/books',auth,allow('school_admin'),async(req,res)=>{const {title,subject,part,part_order,grade_level_id}=req.body||{};if(!title||!subject||!grade_level_id)return res.status(400).json({error:'title_subject_and_grade_level_required'});const level=await q('SELECT g.id,g.name FROM school_grade_levels g JOIN school_academic_stages s ON s.id=g.stage_id AND s.school_id=g.school_id WHERE g.id=$1 AND g.school_id=$2 AND g.is_active=true AND s.is_active=true',[grade_level_id,req.user.school_id]);if(!level.rowCount)return res.status(400).json({error:'invalid_grade_level'});const labels={1:'الجزء الأول',2:'الجزء الثاني',3:'الجزء الثالث',4:'الجزء الرابع',5:'الجزء الخامس',6:'الجزء السادس',7:'الجزء السابع',8:'الجزء الثامن',9:'الجزء التاسع',10:'الجزء العاشر'};let order=part_order==null||part_order===''?null:Number(part_order);if(order!==null&&(!Number.isInteger(order)||order<1||order>20))return res.status(400).json({error:'invalid_book_part'});if(order===null&&part){const match=Object.entries(labels).find(([,label])=>label===String(part).trim());if(match)order=Number(match[0]);}const label=order?labels[order]||('الجزء '+order):(part?String(part).trim():null);const r=await q('INSERT INTO books(school_id,title,subject,grade,grade_level_id,part_label,part_order,created_by) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *',[req.user.school_id,String(title).trim(),subject,level.rows[0].name,grade_level_id,label,order,req.user.sub]);res.status(201).json(r.rows[0])});
app.put('/api/books/:id',auth,allow('school_admin'),async(req,res)=>{
 const {title,subject,grade,grade_level_id,part_order}=req.body||{};
 if(!title||!subject)return res.status(400).json({error:'title_and_subject_required'});
 const current=await q('SELECT id,subject,grade,grade_level_id,part_order,part_label FROM books WHERE id=$1 AND school_id=$2',[req.params.id,req.user.school_id]);
 if(!current.rowCount)return res.status(404).json({error:'book_not_found'});
 let level=null,requestedGrade=typeof grade==='string'&&grade.trim()?grade.trim():current.rows[0].grade;
 if(grade_level_id){
  const found=await q('SELECT id,name FROM school_grade_levels WHERE id=$1 AND school_id=$2 AND is_active=true',[grade_level_id,req.user.school_id]);
  if(!found.rowCount)return res.status(400).json({error:'invalid_grade_level'});
  level=found.rows[0];requestedGrade=level.name;
 }
 const requestedPartOrder=part_order===undefined?(current.rows[0].part_order??null):(part_order==null||part_order===''?null:Number(part_order));if(requestedPartOrder!==null&&(!Number.isInteger(requestedPartOrder)||requestedPartOrder<1||requestedPartOrder>20))return res.status(400).json({error:'invalid_book_part'});const partLabels={1:'الجزء الأول',2:'الجزء الثاني',3:'الجزء الثالث',4:'الجزء الرابع',5:'الجزء الخامس',6:'الجزء السادس',7:'الجزء السابع',8:'الجزء الثامن',9:'الجزء التاسع',10:'الجزء العاشر'};const requestedPartLabel=requestedPartOrder?(partLabels[requestedPartOrder]||('الجزء '+requestedPartOrder)):null;const changesScope=String(current.rows[0].subject)!==String(subject)||String(current.rows[0].grade)!==String(requestedGrade)||(grade_level_id&&current.rows[0].grade_level_id!==grade_level_id);
 if(changesScope){
  const assigned=await q('SELECT 1 FROM teacher_assignment_grades WHERE book_id=$1 LIMIT 1',[req.params.id]);
  if(assigned.rowCount)return res.status(409).json({error:'cannot_change_subject_or_grade_while_assigned'});
 }
 if(!level&&requestedGrade!==current.rows[0].grade){
  const found=await q('SELECT id,name FROM school_grade_levels WHERE school_id=$1 AND lower(trim(name))=lower(trim($2)) AND is_active=true',[req.user.school_id,requestedGrade]);
  if(found.rowCount!==1)return res.status(400).json({error:found.rowCount?'grade_level_required_for_repeated_grade_name':'invalid_grade_level'});
  level=found.rows[0];
 }
 const nextLevel=level?.id||current.rows[0].grade_level_id||null;
 if((current.rows[0].part_order??null)!==requestedPartOrder){const assigned=await q('SELECT 1 FROM teacher_assignment_grades WHERE book_id=$1 LIMIT 1',[req.params.id]);if(assigned.rowCount)return res.status(409).json({error:'cannot_change_part_while_assigned'});}
 const r=await q('UPDATE books SET title=$1,subject=$2,grade=$3,grade_level_id=$4,part_label=$5,part_order=$6 WHERE id=$7 AND school_id=$8 RETURNING *',[title,subject,requestedGrade,nextLevel,requestedPartLabel,requestedPartOrder,req.params.id,req.user.school_id]);
 res.json(r.rows[0]);
});
app.delete('/api/books/:id',auth,allow('school_admin'),async(req,res)=>{const client=await pool.connect();try{await client.query('BEGIN');const book=await client.query('SELECT id FROM books WHERE id=$1 AND school_id=$2 FOR UPDATE',[req.params.id,req.user.school_id]);if(!book.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'book_not_found'});}const linked=await client.query(`SELECT EXISTS(SELECT 1 FROM units WHERE book_id=$1) OR EXISTS(SELECT 1 FROM lessons_chunks WHERE book_id=$1) OR EXISTS(SELECT 1 FROM teacher_assignment_grades WHERE book_id=$1) OR EXISTS(SELECT 1 FROM teacher_book_assignments WHERE book_id=$1) OR EXISTS(SELECT 1 FROM school_curriculum_settings WHERE book_id=$1) OR EXISTS(SELECT 1 FROM teacher_lesson_sessions WHERE book_id=$1) OR EXISTS(SELECT 1 FROM student_questions WHERE book_id=$1) AS has_linked_data`,[req.params.id]);if(linked.rows[0].has_linked_data){await client.query('ROLLBACK');return res.status(409).json({error:'book_has_linked_data'});}await client.query('DELETE FROM books WHERE id=$1 AND school_id=$2',[req.params.id,req.user.school_id]);await client.query('DELETE FROM teacher_assignments ta WHERE ta.school_id=$1 AND NOT EXISTS(SELECT 1 FROM teacher_assignment_grades ag WHERE ag.assignment_id=ta.id)',[req.user.school_id]);await client.query('COMMIT');res.json({ok:true});}catch(e){await client.query('ROLLBACK');console.error(e);res.status(500).json({error:'book_delete_failed'});}finally{client.release()}});
app.get('/api/admin/teachers',auth,allow('school_admin'),async(req,res)=>{const r=await q("SELECT id,full_name,login_id FROM users WHERE school_id=$1 AND role='teacher' AND is_active=true ORDER BY full_name",[req.user.school_id]);res.json(r.rows)});
app.get('/api/admin/books',auth,allow('school_admin'),async(req,res)=>{const r=await q(`SELECT b.id,b.title,b.subject,b.grade,b.grade_level_id,b.part_label,b.part_order,g.stage_id,s.name AS stage_name,g.name AS grade_name FROM books b LEFT JOIN school_grade_levels g ON g.id=b.grade_level_id AND g.school_id=b.school_id LEFT JOIN school_academic_stages s ON s.id=g.stage_id AND s.school_id=g.school_id WHERE b.school_id=$1 ORDER BY b.subject,s.position,g.position,b.grade,b.title`,[req.user.school_id]);res.json(r.rows)});
app.get('/api/admin/assignments',auth,allow('school_admin'),async(req,res)=>{const r=await q(`SELECT ta.id,ta.teacher_id,u.full_name AS teacher_name,ta.subject,ta.status,ag.id AS grade_link_id,ag.grade,ag.grade_level_id,g.stage_id,s.name AS stage_name,g.name AS grade_level_name,ag.section,ag.book_id,concat_ws(' — ',b.title,b.part_label) AS book_title,b.part_label,b.part_order,ag.academic_term_id,at.name AS academic_term_name,at.term_order AS academic_term_order,ag.status AS grade_status,ag.academic_year FROM teacher_assignments ta JOIN users u ON u.id=ta.teacher_id LEFT JOIN teacher_assignment_grades ag ON ag.assignment_id=ta.id LEFT JOIN school_academic_terms at ON at.id=ag.academic_term_id AND at.school_id=ta.school_id AND at.academic_year=ag.academic_year LEFT JOIN school_grade_levels g ON g.id=ag.grade_level_id LEFT JOIN school_academic_stages s ON s.id=g.stage_id AND s.school_id=ta.school_id LEFT JOIN books b ON b.id=ag.book_id AND b.school_id=ta.school_id WHERE ta.school_id=$1 ORDER BY u.full_name,ta.subject,s.position,g.position,ag.grade,ag.section`,[req.user.school_id]);res.json(r.rows)});

app.get('/api/teacher/assignments',auth,allow('teacher'),async(req,res)=>{const r=await q(`SELECT ta.id AS assignment_id,ta.subject,ag.grade,ag.grade_level_id,g.stage_id,s.name AS stage_name,g.name AS grade_level_name,ag.section,ag.book_id,concat_ws(' — ',b.title,b.part_label) AS book_title,b.part_label,b.part_order,ag.academic_term_id,at.name AS academic_term_name,at.term_order AS academic_term_order,ag.academic_year FROM teacher_assignments ta JOIN teacher_assignment_grades ag ON ag.assignment_id=ta.id JOIN books b ON b.id=ag.book_id LEFT JOIN school_academic_terms at ON at.id=ag.academic_term_id AND at.school_id=ta.school_id AND at.academic_year=ag.academic_year LEFT JOIN school_grade_levels g ON g.id=ag.grade_level_id LEFT JOIN school_academic_stages s ON s.id=g.stage_id AND s.school_id=ta.school_id JOIN school_academic_year_settings ay ON ay.school_id=ta.school_id AND ay.academic_year=ag.academic_year WHERE ta.school_id=$1 AND ta.teacher_id=$2 AND ta.status='active' AND ag.status='active' AND b.school_id=$1 ORDER BY ta.subject,s.position,g.position,ag.grade,ag.section`,[req.user.school_id,req.user.sub]);res.json(r.rows)});
app.post('/api/teacher/assignments',auth,allow('school_admin'),async(req,res)=>{
 try{
  const {teacher_id}=req.body||{};
  let batches=Array.isArray(req.body?.assignments)?req.body.assignments:[{subject:req.body?.subject,grades:req.body?.grades||((req.body?.book_id&&req.body?.grade)?[{grade:req.body.grade,book_id:req.body.book_id,section:req.body.section,grade_level_id:req.body.grade_level_id}]:[])}];
  if(!teacher_id||!batches.length||batches.length>50||batches.some(x=>typeof x?.subject!=='string'||!x.subject.trim()||!Array.isArray(x.grades)||!x.grades.length||x.grades.length>200))return res.status(400).json({error:'teacher_subjects_and_grade_levels_required'});
  const teacher=await q("SELECT id FROM users WHERE id=$1 AND school_id=$2 AND role='teacher' AND is_active=true",[teacher_id,req.user.school_id]);
  if(!teacher.rowCount)return res.status(400).json({error:'teacher_not_in_school'});
  const client=await pool.connect();
  try{
   await client.query('BEGIN');
   const yearResult=await client.query('SELECT academic_year FROM school_academic_year_settings WHERE school_id=$1 FOR SHARE',[req.user.school_id]);
   if(!yearResult.rowCount){await client.query('ROLLBACK');return res.status(409).json({error:'academic_year_not_configured'});}
   const currentYear=yearResult.rows[0].academic_year, saved=[];
   const seen=new Set();
   for(const batch of batches){
    const subject=batch.subject.trim();
    const ids=[...new Set(batch.grades.map(x=>x?.book_id).filter(Boolean))];
    const books=await client.query(`SELECT b.id,b.subject,b.grade,b.grade_level_id,b.part_label,b.part_order,
      CASE WHEN b.grade_level_id IS NOT NULL THEN b.grade_level_id
       WHEN (SELECT count(*) FROM school_grade_levels gl WHERE gl.school_id=b.school_id AND lower(trim(gl.name))=lower(trim(b.grade)))=1
       THEN (SELECT gl.id FROM school_grade_levels gl WHERE gl.school_id=b.school_id AND lower(trim(gl.name))=lower(trim(b.grade)) LIMIT 1)
       ELSE NULL END AS resolved_grade_level_id
      FROM books b WHERE b.id=ANY($1::uuid[]) AND b.school_id=$2`,[ids,req.user.school_id]);
    if(!ids.length||books.rowCount!==ids.length||books.rows.some(b=>b.subject!==subject))throw Object.assign(new Error('invalid_books_or_subject'),{status:400});
    for(const g of batch.grades){
     const b=books.rows.find(x=>x.id===g.book_id);
     const gradeLevelId=g.grade_level_id||b?.resolved_grade_level_id;
     if(!b||!gradeLevelId||!g.grade||String(b.grade)!==String(g.grade))throw Object.assign(new Error('grade_level_required_or_book_mismatch'),{status:400});
     const level=await client.query(`SELECT gl.id,gl.name,gl.stage_id FROM school_grade_levels gl JOIN school_academic_stages st ON st.id=gl.stage_id AND st.school_id=gl.school_id WHERE gl.id=$1 AND gl.school_id=$2 AND gl.is_active=true AND st.is_active=true`,[gradeLevelId,req.user.school_id]);
     if(!level.rowCount||String(level.rows[0].name)!==String(g.grade)||!b.resolved_grade_level_id||b.resolved_grade_level_id!==gradeLevelId)throw Object.assign(new Error('invalid_grade_level_for_book'),{status:400});
     const termId=g.academic_term_id||null;if(termId){const term=await client.query("SELECT id FROM school_academic_terms WHERE id=$1 AND school_id=$2 AND academic_year=$3 AND status='open'",[termId,req.user.school_id,currentYear]);if(!term.rowCount)throw Object.assign(new Error('academic_term_unavailable'),{status:400});}
     const identity=[subject,gradeLevelId,g.book_id,String(g.section||''),String(termId||'')].join('|');
     if(seen.has(identity))throw Object.assign(new Error('duplicate_assignment_in_request'),{status:400});
     seen.add(identity);
    }
    const a=await client.query(`INSERT INTO teacher_assignments(school_id,teacher_id,subject,created_by) VALUES($1,$2,$3,$4) ON CONFLICT(school_id,teacher_id,subject) DO UPDATE SET status='active' RETURNING *`,[req.user.school_id,teacher_id,subject,req.user.sub]);
    for(const g of batch.grades){
     const b=books.rows.find(x=>x.id===g.book_id),gradeLevelId=g.grade_level_id||b.resolved_grade_level_id;
     const termId=g.academic_term_id||null;
     if(termId){await client.query(`INSERT INTO teacher_assignment_grades(assignment_id,grade,grade_level_id,book_id,section,status,academic_year,academic_term_id) VALUES($1,$2,$3,$4,$5,'active',$6,$7) ON CONFLICT (assignment_id,grade_level_id,book_id,(COALESCE(section,'')),academic_year,academic_term_id) WHERE grade_level_id IS NOT NULL AND academic_term_id IS NOT NULL DO UPDATE SET status='active'`,[a.rows[0].id,g.grade,gradeLevelId,g.book_id,g.section||null,currentYear,termId]);}
     else{await client.query(`INSERT INTO teacher_assignment_grades(assignment_id,grade,grade_level_id,book_id,section,status,academic_year,academic_term_id) VALUES($1,$2,$3,$4,$5,'active',$6,NULL) ON CONFLICT (assignment_id,grade_level_id,book_id,(COALESCE(section,'')),academic_year) WHERE grade_level_id IS NOT NULL AND academic_term_id IS NULL DO UPDATE SET status='active'`,[a.rows[0].id,g.grade,gradeLevelId,g.book_id,g.section||null,currentYear]);}
     await client.query(`INSERT INTO teacher_book_assignments(school_id,teacher_id,book_id,grade) VALUES($1,$2,$3,$4) ON CONFLICT(school_id,teacher_id,book_id,grade) DO NOTHING`,[req.user.school_id,teacher_id,g.book_id,g.grade]);
    }
    saved.push({assignment:a.rows[0],subject,grades:batch.grades});
   }
   await client.query('COMMIT');res.status(201).json({assignments:saved,academic_year:currentYear});
  }catch(e){await client.query('ROLLBACK');throw e;}finally{client.release();}
 }catch(e){console.error(e);res.status(e.status||400).json({error:e.message==='duplicate_assignment_in_request'?'duplicate_assignment_in_request':e.message==='invalid_grade_level_for_book'?'invalid_grade_level_for_book':e.message==='grade_level_required_or_book_mismatch'?'grade_level_required_or_book_mismatch':e.message==='academic_term_unavailable'?'academic_term_unavailable':'assignment_failed'});}
});
app.delete('/api/teacher/assignments/:id/grades/:gradeLinkId',auth,allow('school_admin'),async(req,res)=>{const r=await q("UPDATE teacher_assignment_grades ag SET status='inactive' FROM teacher_assignments ta WHERE EXISTS(SELECT 1 FROM school_academic_year_settings ay WHERE ay.school_id=ta.school_id AND ay.academic_year=ag.academic_year) AND ag.id=$1 AND ag.assignment_id=ta.id AND ta.id=$2 AND ta.school_id=$3 RETURNING ag.id",[req.params.gradeLinkId,req.params.id,req.user.school_id]);if(!r.rowCount)return res.status(404).json({error:'assignment_not_found_or_historical'});res.json({ok:true})});
app.post('/api/admin/assignments/:id/grades/:gradeLinkId/reactivate',auth,allow('school_admin'),async(req,res)=>{const r=await q("UPDATE teacher_assignment_grades ag SET status='active' FROM teacher_assignments ta JOIN users u ON u.id=ta.teacher_id AND u.school_id=ta.school_id AND u.role='teacher' AND u.is_active=true WHERE EXISTS(SELECT 1 FROM school_academic_year_settings ay WHERE ay.school_id=ta.school_id AND ay.academic_year=ag.academic_year) AND ag.id=$1 AND ag.assignment_id=ta.id AND ta.id=$2 AND ta.school_id=$3 AND ta.status='active' AND EXISTS(SELECT 1 FROM books b WHERE b.id=ag.book_id AND b.school_id=ta.school_id) RETURNING ag.id",[req.params.gradeLinkId,req.params.id,req.user.school_id]);if(!r.rowCount)return res.status(404).json({error:'assignment_not_found_or_unavailable'});res.json({ok:true})});
app.put('/api/teacher/curriculum',auth,allow('teacher'),async(req,res)=>{const {book_id,active_unit_id,teacher_guidance}=req.body||{};const assigned=await q("SELECT 1 FROM teacher_assignment_grades ag JOIN teacher_assignments ta ON ta.id=ag.assignment_id JOIN school_academic_year_settings ay ON ay.school_id=ta.school_id AND ay.academic_year=ag.academic_year WHERE ta.school_id=$1 AND ta.teacher_id=$2 AND ag.book_id=$3 AND ta.status='active' AND ag.status='active'",[req.user.school_id,req.user.sub,book_id]);if(!assigned.rowCount)return res.status(403).json({error:'book_not_assigned'});if(active_unit_id){const unit=await q('SELECT id FROM units WHERE id=$1 AND book_id=$2',[active_unit_id,book_id]);if(!unit.rowCount)return res.status(400).json({error:'unit_not_in_book'});}const r=await q(`INSERT INTO school_curriculum_settings(school_id,teacher_id,book_id,active_unit_id,teacher_guidance) VALUES($1,$2,$3,$4,$5) ON CONFLICT(school_id,teacher_id,book_id) DO UPDATE SET active_unit_id=EXCLUDED.active_unit_id,teacher_guidance=EXCLUDED.teacher_guidance,updated_at=now() RETURNING *`,[req.user.school_id,req.user.sub,book_id,active_unit_id||null,teacher_guidance||'']);res.json(r.rows[0])});
// Teacher lesson sessions and saved whiteboard pages.
app.post('/api/teacher/assignments/:id/units',auth,allow('teacher'),(req,res)=>res.status(410).json({error:'units_are_legacy_read_only'}));
app.get('/api/teacher/lessons',auth,allow('teacher'),async(req,res)=>{const r=await q(`SELECT s.*,concat_ws(' — ',b.title,b.part_label) AS book_title,u.title AS unit_title,at.name AS academic_term_name,at.status AS academic_term_status FROM teacher_lesson_sessions s LEFT JOIN school_academic_terms at ON at.id=s.academic_term_id AND at.school_id=s.school_id AND at.academic_year=s.academic_year JOIN books b ON b.id=s.book_id LEFT JOIN units u ON u.id=s.unit_id JOIN teacher_assignments ta ON ta.id=s.assignment_id AND ta.school_id=s.school_id AND ta.teacher_id=s.teacher_id AND ta.status='active' JOIN teacher_assignment_grades ag ON ag.assignment_id=ta.id AND ag.book_id=s.book_id AND ag.grade=s.grade AND (s.grade_level_id IS NULL OR ag.grade_level_id=s.grade_level_id) AND ag.section IS NOT DISTINCT FROM s.section AND ag.academic_year=s.academic_year AND (ag.academic_term_id IS NULL OR ag.academic_term_id=s.academic_term_id) AND ag.status='active' JOIN school_academic_year_settings ay ON ay.school_id=s.school_id AND ay.academic_year=s.academic_year WHERE s.school_id=$1 AND s.teacher_id=$2 ORDER BY s.updated_at DESC`,[req.user.school_id,req.user.sub]);res.json(r.rows)});
app.post('/api/teacher/lessons',auth,allow('teacher'),async(req,res)=>{const {book_id,grade,grade_level_id,section,title,lesson_title,academic_term_id}=req.body||{};if(!book_id||!grade||!lesson_title||!academic_term_id)return res.status(400).json({error:'book_grade_lesson_required'});const a=await q(`SELECT ta.id,ag.academic_year,ag.grade_level_id FROM teacher_assignments ta JOIN teacher_assignment_grades ag ON ag.assignment_id=ta.id JOIN books b ON b.id=ag.book_id JOIN school_academic_year_settings ay ON ay.school_id=ta.school_id AND ay.academic_year=ag.academic_year JOIN school_academic_terms at ON at.id=$7 AND at.school_id=ta.school_id AND at.academic_year=ag.academic_year AND at.status='open' WHERE ta.school_id=$1 AND ta.teacher_id=$2 AND ag.book_id=$3 AND ag.grade=$4 AND ag.section IS NOT DISTINCT FROM $5 AND ($6::uuid IS NOT NULL AND ag.grade_level_id=$6 OR $6::uuid IS NULL AND ag.grade_level_id IS NULL) AND b.school_id=$1 AND ta.status='active' AND ag.status='active' AND (ag.academic_term_id IS NULL OR ag.academic_term_id=$7) LIMIT 1`,[req.user.school_id,req.user.sub,book_id,grade,section||null,grade_level_id||null,academic_term_id]);if(!a.rowCount)return res.status(403).json({error:'book_grade_section_not_assigned'});const r=await q(`INSERT INTO teacher_lesson_sessions(school_id,teacher_id,assignment_id,grade,grade_level_id,section,book_id,unit_id,title,lesson_title,academic_year,academic_term_id) VALUES($1,$2,$3,$4,$5,$6,$7,NULL,$8,$9,$10,$11) RETURNING *`,[req.user.school_id,req.user.sub,a.rows[0].id,grade,a.rows[0].grade_level_id,section||null,book_id,title||'',lesson_title,a.rows[0].academic_year,academic_term_id]);res.status(201).json({...r.rows[0],pages:[],notes:[]})});
app.get('/api/teacher/lessons/:id',auth,allow('teacher'),async(req,res)=>{const s=await q(`SELECT s.*,at.name AS academic_term_name,at.status AS academic_term_status FROM teacher_lesson_sessions s LEFT JOIN school_academic_terms at ON at.id=s.academic_term_id AND at.school_id=s.school_id AND at.academic_year=s.academic_year JOIN teacher_assignments ta ON ta.id=s.assignment_id AND ta.school_id=s.school_id AND ta.teacher_id=s.teacher_id AND ta.status='active' JOIN teacher_assignment_grades ag ON ag.assignment_id=ta.id AND ag.book_id=s.book_id AND ag.grade=s.grade AND (s.grade_level_id IS NULL OR ag.grade_level_id=s.grade_level_id) AND ag.section IS NOT DISTINCT FROM s.section AND ag.academic_year=s.academic_year AND (ag.academic_term_id IS NULL OR ag.academic_term_id=s.academic_term_id) AND ag.status='active' JOIN school_academic_year_settings ay ON ay.school_id=s.school_id AND ay.academic_year=s.academic_year JOIN books b ON b.id=s.book_id AND b.school_id=s.school_id WHERE s.id=$1 AND s.school_id=$2 AND s.teacher_id=$3`,[req.params.id,req.user.school_id,req.user.sub]);if(!s.rowCount)return res.status(404).json({error:'lesson_not_found'});const [p,n]=await Promise.all([q('SELECT id,page_number,elements FROM whiteboard_pages WHERE session_id=$1 ORDER BY page_number',[req.params.id]),q('SELECT id,visibility,content,created_at,updated_at FROM teacher_lesson_notes WHERE session_id=$1 ORDER BY created_at DESC',[req.params.id])]);res.json({...s.rows[0],pages:p.rows,notes:n.rows})});
app.put('/api/teacher/lessons/:id',auth,allow('teacher'),async(req,res)=>{const {title,lesson_title,lesson_description,status,content,pages}=req.body||{};if(!['draft','published'].includes(status)||typeof content!=='string'||content.length>100000||(lesson_description!==undefined&&(typeof lesson_description!=='string'||lesson_description.length>2000))||(pages!==undefined&&(!Array.isArray(pages)||pages.length>40||pages.some(p=>!Number.isInteger(p.page_number)||p.page_number<1||!Array.isArray(p.elements)||p.elements.length>500))))return res.status(400).json({error:'invalid_lesson_payload'});const client=await pool.connect();try{await client.query('BEGIN');const access=await client.query(`SELECT s.id,s.academic_term_id,at.status AS academic_term_status FROM teacher_lesson_sessions s LEFT JOIN school_academic_terms at ON at.id=s.academic_term_id AND at.school_id=s.school_id AND at.academic_year=s.academic_year JOIN teacher_assignments ta ON ta.id=s.assignment_id AND ta.school_id=s.school_id AND ta.teacher_id=s.teacher_id AND ta.status='active' JOIN teacher_assignment_grades ag ON ag.assignment_id=ta.id AND ag.book_id=s.book_id AND ag.grade=s.grade AND (s.grade_level_id IS NULL OR ag.grade_level_id=s.grade_level_id) AND ag.section IS NOT DISTINCT FROM s.section AND ag.academic_year=s.academic_year AND (ag.academic_term_id IS NULL OR ag.academic_term_id=s.academic_term_id) AND ag.status='active' JOIN school_academic_year_settings ay ON ay.school_id=s.school_id AND ay.academic_year=s.academic_year WHERE s.id=$1 AND s.school_id=$2 AND s.teacher_id=$3 FOR SHARE OF ta,ag`,[req.params.id,req.user.school_id,req.user.sub]);if(!access.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'lesson_not_found'});}if(access.rows[0].academic_term_id&&access.rows[0].academic_term_status!=='open'){await client.query('ROLLBACK');return res.status(409).json({error:'academic_term_closed'});}const s=await client.query('UPDATE teacher_lesson_sessions SET title=$1,lesson_title=$2,lesson_content=$3,lesson_description=$4,status=$5,updated_at=now() WHERE id=$6 AND school_id=$7 AND teacher_id=$8 RETURNING id',[title||'',lesson_title||'',content,lesson_description||'',status,req.params.id,req.user.school_id,req.user.sub]);if(!s.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'lesson_not_found'});}for(const p of (pages||[]))await client.query(`INSERT INTO whiteboard_pages(session_id,page_number,elements,updated_at) VALUES($1,$2,$3::jsonb,now()) ON CONFLICT(session_id,page_number) DO UPDATE SET elements=EXCLUDED.elements,updated_at=now()`,[req.params.id,p.page_number,JSON.stringify(p.elements)]);await client.query('COMMIT');res.json({ok:true,status});}catch(e){await client.query('ROLLBACK');console.error(e);res.status(500).json({error:'lesson_save_failed'});}finally{client.release()}});
app.post('/api/teacher/lessons/:id/notes',auth,allow('teacher'),async(req,res)=>{const {content,visibility='private'}=req.body||{};if(!content||!['private','published'].includes(visibility))return res.status(400).json({error:'invalid_note'});const s=await q(`SELECT s.id FROM teacher_lesson_sessions s JOIN teacher_assignments ta ON ta.id=s.assignment_id AND ta.school_id=s.school_id AND ta.teacher_id=s.teacher_id AND ta.status='active' JOIN teacher_assignment_grades ag ON ag.assignment_id=ta.id AND ag.book_id=s.book_id AND ag.grade=s.grade AND (s.grade_level_id IS NULL OR ag.grade_level_id=s.grade_level_id) AND ag.section IS NOT DISTINCT FROM s.section AND ag.academic_year=s.academic_year AND (ag.academic_term_id IS NULL OR ag.academic_term_id=s.academic_term_id) AND ag.status='active' JOIN school_academic_year_settings ay ON ay.school_id=s.school_id AND ay.academic_year=s.academic_year WHERE s.id=$1 AND s.school_id=$2 AND s.teacher_id=$3`,[req.params.id,req.user.school_id,req.user.sub]);if(!s.rowCount)return res.status(404).json({error:'lesson_not_found'});const r=await q('INSERT INTO teacher_lesson_notes(session_id,teacher_id,visibility,content) VALUES($1,$2,$3,$4) RETURNING *',[req.params.id,req.user.sub,visibility,content]);res.status(201).json(r.rows[0])});
app.delete('/api/teacher/lessons/:id/notes/:noteId',auth,allow('teacher'),async(req,res)=>{const r=await q(`DELETE FROM teacher_lesson_notes n USING teacher_lesson_sessions s,teacher_assignments ta,teacher_assignment_grades ag WHERE n.id=$1 AND n.session_id=s.id AND s.id=$2 AND s.school_id=$3 AND s.teacher_id=$4 AND ta.id=s.assignment_id AND ta.school_id=s.school_id AND ta.teacher_id=s.teacher_id AND ta.status='active' AND ag.assignment_id=ta.id AND ag.book_id=s.book_id AND ag.grade=s.grade AND (s.grade_level_id IS NULL OR ag.grade_level_id=s.grade_level_id) AND ag.section IS NOT DISTINCT FROM s.section AND ag.academic_year=s.academic_year AND (ag.academic_term_id IS NULL OR ag.academic_term_id=s.academic_term_id) AND ag.status='active' AND EXISTS(SELECT 1 FROM school_academic_year_settings ay WHERE ay.school_id=s.school_id AND ay.academic_year=s.academic_year) RETURNING n.id`,[req.params.noteId,req.params.id,req.user.school_id,req.user.sub]);if(!r.rowCount)return res.status(404).json({error:'note_not_found'});res.json({ok:true})});
app.get('/api/student/lessons',auth,allow('student'),async(req,res)=>{const r=await q(`SELECT s.id,s.title,s.lesson_title,s.lesson_description,s.grade,s.section,s.book_id,at.name AS academic_term_name,concat_ws(' — ',b.title,b.part_label) AS book_title,s.unit_id,u.title AS unit_title,s.updated_at FROM teacher_lesson_sessions s JOIN users su ON su.id=$2 AND su.school_id=s.school_id AND su.role='student' AND su.is_active=true JOIN enrollments en ON en.school_id=su.school_id AND en.student_id=su.id AND en.grade=s.grade AND (s.grade_level_id IS NULL OR en.grade_level_id=s.grade_level_id) AND en.section IS NOT DISTINCT FROM s.section AND en.academic_year=s.academic_year AND en.status='active' JOIN books b ON b.id=s.book_id AND b.school_id=s.school_id LEFT JOIN school_academic_terms at ON at.id=s.academic_term_id AND at.school_id=s.school_id AND at.academic_year=s.academic_year LEFT JOIN units u ON u.id=s.unit_id JOIN teacher_assignment_grades ag ON ag.assignment_id=s.assignment_id AND ag.book_id=s.book_id AND ag.grade=s.grade AND (s.grade_level_id IS NULL OR ag.grade_level_id=s.grade_level_id) AND ag.section IS NOT DISTINCT FROM s.section AND ag.academic_year=s.academic_year AND (ag.academic_term_id IS NULL OR ag.academic_term_id=s.academic_term_id) AND ag.status='active' JOIN teacher_assignments ta ON ta.id=s.assignment_id AND ta.id=ag.assignment_id AND ta.school_id=s.school_id AND ta.teacher_id=s.teacher_id AND ta.status='active' WHERE s.school_id=$1 AND s.grade=COALESCE(su.grade,'') AND s.section IS NOT DISTINCT FROM su.section AND EXISTS(SELECT 1 FROM school_academic_year_settings ay WHERE ay.school_id=s.school_id AND ay.academic_year=s.academic_year) AND s.status='published' ORDER BY s.updated_at DESC`,[req.user.school_id,req.user.sub]);res.json(r.rows)});
app.get('/api/student/lessons/:id',auth,allow('student'),async(req,res)=>{const s=await q(`SELECT s.id,s.title,s.lesson_title,s.lesson_description,s.grade,s.section,s.book_id,at.name AS academic_term_name,concat_ws(' — ',b.title,b.part_label) AS book_title,s.unit_id,u.title AS unit_title,s.lesson_content FROM teacher_lesson_sessions s JOIN users su ON su.id=$3 AND su.school_id=s.school_id AND su.role='student' AND su.is_active=true JOIN enrollments en ON en.school_id=su.school_id AND en.student_id=su.id AND en.grade=s.grade AND (s.grade_level_id IS NULL OR en.grade_level_id=s.grade_level_id) AND en.section IS NOT DISTINCT FROM s.section AND en.academic_year=s.academic_year AND en.status='active' JOIN books b ON b.id=s.book_id AND b.school_id=s.school_id LEFT JOIN school_academic_terms at ON at.id=s.academic_term_id AND at.school_id=s.school_id AND at.academic_year=s.academic_year LEFT JOIN units u ON u.id=s.unit_id JOIN teacher_assignment_grades ag ON ag.assignment_id=s.assignment_id AND ag.book_id=s.book_id AND ag.grade=s.grade AND (s.grade_level_id IS NULL OR ag.grade_level_id=s.grade_level_id) AND ag.section IS NOT DISTINCT FROM s.section AND ag.academic_year=s.academic_year AND (ag.academic_term_id IS NULL OR ag.academic_term_id=s.academic_term_id) AND ag.status='active' JOIN teacher_assignments ta ON ta.id=s.assignment_id AND ta.id=ag.assignment_id AND ta.school_id=s.school_id AND ta.teacher_id=s.teacher_id AND ta.status='active' WHERE s.id=$1 AND s.school_id=$2 AND s.grade=COALESCE(su.grade,'') AND s.section IS NOT DISTINCT FROM su.section AND EXISTS(SELECT 1 FROM school_academic_year_settings ay WHERE ay.school_id=s.school_id AND ay.academic_year=s.academic_year) AND s.status='published'`,[req.params.id,req.user.school_id,req.user.sub]);if(!s.rowCount)return res.status(404).json({error:'lesson_not_found'});const [p,n]=await Promise.all([q('SELECT page_number,elements FROM whiteboard_pages WHERE session_id=$1 ORDER BY page_number',[req.params.id]),q("SELECT id,content FROM teacher_lesson_notes WHERE session_id=$1 AND visibility='published' ORDER BY created_at",[req.params.id])]);res.json({...s.rows[0],pages:p.rows,notes:n.rows})});
/* Direct lesson conversations: every read/write is scoped to the exact lesson assignment and enrolled student. */
app.post('/api/student/lessons/:id/messages',auth,allow('student'),async(req,res)=>{const {message}=req.body||{};if(typeof message!=='string'||!message.trim()||message.length>5000)return res.status(400).json({error:'message_required'});const client=await pool.connect();try{await client.query('BEGIN');const lesson=await client.query(`SELECT s.id,s.teacher_id,s.assignment_id FROM teacher_lesson_sessions s JOIN users su ON su.id=$3 AND su.school_id=s.school_id AND su.role='student' AND su.is_active=true JOIN enrollments en ON en.school_id=su.school_id AND en.student_id=su.id AND en.grade=s.grade AND (s.grade_level_id IS NULL OR en.grade_level_id=s.grade_level_id) AND en.section IS NOT DISTINCT FROM s.section AND en.academic_year=s.academic_year AND en.status='active' JOIN teacher_assignment_grades ag ON ag.assignment_id=s.assignment_id AND ag.book_id=s.book_id AND ag.grade=s.grade AND (s.grade_level_id IS NULL OR ag.grade_level_id=s.grade_level_id) AND ag.section IS NOT DISTINCT FROM s.section AND ag.academic_year=s.academic_year AND (ag.academic_term_id IS NULL OR ag.academic_term_id=s.academic_term_id) AND ag.status='active' JOIN teacher_assignments ta ON ta.id=s.assignment_id AND ta.school_id=s.school_id AND ta.teacher_id=s.teacher_id AND ta.status='active' WHERE s.id=$1 AND s.school_id=$2 AND s.grade=COALESCE(su.grade,'') AND s.section IS NOT DISTINCT FROM su.section AND EXISTS(SELECT 1 FROM school_academic_year_settings ay WHERE ay.school_id=s.school_id AND ay.academic_year=s.academic_year) AND s.status='published' FOR SHARE OF s,su,en,ag,ta`,[req.params.id,req.user.school_id,req.user.sub]);if(!lesson.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'lesson_not_found'});}const l=lesson.rows[0];const conv=await client.query(`INSERT INTO lesson_conversations(school_id,lesson_id,student_id,teacher_id) VALUES($1,$2,$3,$4) ON CONFLICT(lesson_id,student_id) DO UPDATE SET updated_at=now() RETURNING id`,[req.user.school_id,l.id,req.user.sub,l.teacher_id]);const msg=await client.query(`INSERT INTO lesson_messages(conversation_id,sender_id,sender_role,message) VALUES($1,$2,'student',$3) RETURNING id,message,created_at`,[conv.rows[0].id,req.user.sub,message.trim()]);await client.query('COMMIT');res.status(201).json({conversation_id:conv.rows[0].id,...msg.rows[0]});}catch(e){await client.query('ROLLBACK');console.error(e);res.status(500).json({error:'message_send_failed'});}finally{client.release();}});
app.get('/api/student/lessons/:id/messages',auth,allow('student'),async(req,res)=>{const client=await pool.connect();try{await client.query('BEGIN');const c=await client.query(`SELECT c.id FROM lesson_conversations c JOIN teacher_lesson_sessions s ON s.id=c.lesson_id JOIN users su ON su.id=c.student_id AND su.school_id=c.school_id AND su.role='student' AND su.is_active=true JOIN enrollments en ON en.student_id=c.student_id AND en.school_id=c.school_id AND en.grade=s.grade AND (s.grade_level_id IS NULL OR en.grade_level_id=s.grade_level_id) AND en.section IS NOT DISTINCT FROM s.section AND en.academic_year=s.academic_year AND en.status='active' JOIN teacher_assignment_grades ag ON ag.assignment_id=s.assignment_id AND ag.book_id=s.book_id AND ag.grade=s.grade AND (s.grade_level_id IS NULL OR ag.grade_level_id=s.grade_level_id) AND ag.section IS NOT DISTINCT FROM s.section AND ag.academic_year=s.academic_year AND (ag.academic_term_id IS NULL OR ag.academic_term_id=s.academic_term_id) AND ag.status='active' JOIN teacher_assignments ta ON ta.id=s.assignment_id AND ta.school_id=s.school_id AND ta.teacher_id=s.teacher_id AND ta.status='active' WHERE c.lesson_id=$1 AND c.student_id=$2 AND c.school_id=$3 AND s.status='published' AND EXISTS(SELECT 1 FROM school_academic_year_settings ay WHERE ay.school_id=s.school_id AND ay.academic_year=s.academic_year) FOR SHARE OF s,su,en,ag,ta`,[req.params.id,req.user.sub,req.user.school_id]);if(!c.rowCount){await client.query('COMMIT');return res.json([]);}const r=await client.query('SELECT id,sender_id,sender_role,message,created_at FROM lesson_messages WHERE conversation_id=$1 ORDER BY created_at',[c.rows[0].id]);await client.query("UPDATE lesson_messages SET read_at=COALESCE(read_at,now()) WHERE conversation_id=$1 AND sender_role='teacher'",[c.rows[0].id]);await client.query('COMMIT');res.json(r.rows);}catch(e){await client.query('ROLLBACK');console.error(e);res.status(500).json({error:'messages_read_failed'});}finally{client.release();}});
app.get('/api/teacher/conversations',auth,allow('teacher'),async(req,res)=>{const r=await q(`SELECT c.id AS conversation_id,c.lesson_id,c.student_id,u.full_name AS student_name,s.lesson_title,s.grade,s.section,concat_ws(' — ',b.title,b.part_label) AS book_title,MAX(m.created_at) AS last_message_at,(SELECT message FROM lesson_messages lm WHERE lm.conversation_id=c.id ORDER BY lm.created_at DESC LIMIT 1) AS last_message,COUNT(*) FILTER(WHERE m.sender_role='student' AND m.read_at IS NULL) AS unread_count FROM lesson_conversations c JOIN teacher_lesson_sessions s ON s.id=c.lesson_id AND s.teacher_id=$2 AND s.school_id=$1 JOIN teacher_assignments ta ON ta.id=s.assignment_id AND ta.school_id=s.school_id AND ta.teacher_id=s.teacher_id AND ta.status='active' JOIN teacher_assignment_grades ag ON ag.assignment_id=ta.id AND ag.book_id=s.book_id AND ag.grade=s.grade AND (s.grade_level_id IS NULL OR ag.grade_level_id=s.grade_level_id) AND ag.section IS NOT DISTINCT FROM s.section AND ag.academic_year=s.academic_year AND (ag.academic_term_id IS NULL OR ag.academic_term_id=s.academic_term_id) AND ag.status='active' JOIN school_academic_year_settings ay ON ay.school_id=s.school_id AND ay.academic_year=s.academic_year JOIN users u ON u.id=c.student_id AND u.school_id=c.school_id AND u.role='student' AND u.is_active=true JOIN books b ON b.id=s.book_id AND b.school_id=s.school_id JOIN lesson_messages m ON m.conversation_id=c.id GROUP BY c.id,u.full_name,s.lesson_title,s.grade,s.section,b.title,b.part_label ORDER BY last_message_at DESC`,[req.user.school_id,req.user.sub]);res.json(r.rows);});
app.get('/api/teacher/conversations/:id/messages',auth,allow('teacher'),async(req,res)=>{const c=await q(`SELECT c.id FROM lesson_conversations c JOIN teacher_lesson_sessions s ON s.id=c.lesson_id JOIN school_academic_year_settings ay ON ay.school_id=s.school_id AND ay.academic_year=s.academic_year JOIN teacher_assignments ta ON ta.id=s.assignment_id AND ta.school_id=s.school_id AND ta.teacher_id=s.teacher_id AND ta.status='active' JOIN teacher_assignment_grades ag ON ag.assignment_id=ta.id AND ag.book_id=s.book_id AND ag.grade=s.grade AND (s.grade_level_id IS NULL OR ag.grade_level_id=s.grade_level_id) AND ag.section IS NOT DISTINCT FROM s.section AND ag.academic_year=s.academic_year AND (ag.academic_term_id IS NULL OR ag.academic_term_id=s.academic_term_id) AND ag.status='active' JOIN books b ON b.id=s.book_id AND b.school_id=s.school_id WHERE c.id=$1 AND c.school_id=$2 AND c.teacher_id=$3 AND s.teacher_id=$3 AND s.school_id=$2`,[req.params.id,req.user.school_id,req.user.sub]);if(!c.rowCount)return res.status(404).json({error:'conversation_not_found'});const r=await q('SELECT id,sender_id,sender_role,message,created_at FROM lesson_messages WHERE conversation_id=$1 ORDER BY created_at',[req.params.id]);await q("UPDATE lesson_messages SET read_at=COALESCE(read_at,now()) WHERE conversation_id=$1 AND sender_role='student'",[req.params.id]);res.json(r.rows);});
app.post('/api/teacher/conversations/:id/messages',auth,allow('teacher'),async(req,res)=>{const {message}=req.body||{};if(typeof message!=='string'||!message.trim()||message.length>5000)return res.status(400).json({error:'message_required'});const c=await q(`SELECT c.id FROM lesson_conversations c JOIN teacher_lesson_sessions s ON s.id=c.lesson_id JOIN school_academic_year_settings ay ON ay.school_id=s.school_id AND ay.academic_year=s.academic_year JOIN teacher_assignments ta ON ta.id=s.assignment_id AND ta.school_id=s.school_id AND ta.teacher_id=s.teacher_id AND ta.status='active' JOIN teacher_assignment_grades ag ON ag.assignment_id=ta.id AND ag.book_id=s.book_id AND ag.grade=s.grade AND (s.grade_level_id IS NULL OR ag.grade_level_id=s.grade_level_id) AND ag.section IS NOT DISTINCT FROM s.section AND ag.academic_year=s.academic_year AND (ag.academic_term_id IS NULL OR ag.academic_term_id=s.academic_term_id) AND ag.status='active' JOIN books b ON b.id=s.book_id AND b.school_id=s.school_id WHERE c.id=$1 AND c.school_id=$2 AND c.teacher_id=$3 AND s.teacher_id=$3 AND s.school_id=$2`,[req.params.id,req.user.school_id,req.user.sub]);if(!c.rowCount)return res.status(404).json({error:'conversation_not_found'});const r=await q("INSERT INTO lesson_messages(conversation_id,sender_id,sender_role,message) VALUES($1,$2,'teacher',$3) RETURNING id,message,created_at",[req.params.id,req.user.sub,message.trim()]);await q('UPDATE lesson_conversations SET updated_at=now() WHERE id=$1',[req.params.id]);res.status(201).json(r.rows[0]);});
app.post('/api/teacher/lessons/:id/schedule',auth,allow('teacher'),async(req,res)=>{const {scheduled_at}=req.body||{};const d=new Date(scheduled_at);if(!scheduled_at||Number.isNaN(d.getTime()))return res.status(400).json({error:'valid_scheduled_at_required'});const l=await q("SELECT s.id,s.assignment_id FROM teacher_lesson_sessions s JOIN teacher_assignments ta ON ta.id=s.assignment_id AND ta.school_id=s.school_id AND ta.teacher_id=s.teacher_id AND ta.status='active' JOIN teacher_assignment_grades ag ON ag.assignment_id=s.assignment_id AND ag.book_id=s.book_id AND ag.grade=s.grade AND (s.grade_level_id IS NULL OR ag.grade_level_id=s.grade_level_id) AND ag.section IS NOT DISTINCT FROM s.section AND ag.academic_year=s.academic_year AND (ag.academic_term_id IS NULL OR ag.academic_term_id=s.academic_term_id) AND ag.status='active' JOIN school_academic_year_settings ay ON ay.school_id=s.school_id AND ay.academic_year=s.academic_year WHERE s.id=$1 AND s.school_id=$2 AND s.teacher_id=$3 AND s.status IN ('draft','published') FOR SHARE OF ta,ag",[req.params.id,req.user.school_id,req.user.sub]);if(!l.rowCount)return res.status(404).json({error:'lesson_not_found'});const r=await q(`INSERT INTO lesson_schedule(school_id,lesson_id,assignment_id,teacher_id,scheduled_at) VALUES($1,$2,$3,$4,$5) ON CONFLICT(lesson_id) DO UPDATE SET scheduled_at=EXCLUDED.scheduled_at,updated_at=now() WHERE lesson_schedule.school_id=EXCLUDED.school_id AND lesson_schedule.teacher_id=EXCLUDED.teacher_id RETURNING *`,[req.user.school_id,l.rows[0].id,l.rows[0].assignment_id,req.user.sub,d.toISOString()]);if(!r.rowCount)return res.status(403).json({error:'schedule_not_owned'});res.status(201).json(r.rows[0]);});
app.get('/api/teacher/schedule',auth,allow('teacher'),async(req,res)=>{const r=await q(`SELECT ls.id,ls.scheduled_at,s.id AS lesson_id,s.lesson_title,s.grade,s.section,concat_ws(' — ',b.title,b.part_label) AS book_title FROM lesson_schedule ls JOIN teacher_lesson_sessions s ON s.id=ls.lesson_id JOIN teacher_assignments ta ON ta.id=s.assignment_id AND ta.school_id=s.school_id AND ta.teacher_id=s.teacher_id AND ta.status='active' JOIN teacher_assignment_grades ag ON ag.assignment_id=ta.id AND ag.book_id=s.book_id AND ag.grade=s.grade AND (s.grade_level_id IS NULL OR ag.grade_level_id=s.grade_level_id) AND ag.section IS NOT DISTINCT FROM s.section AND ag.academic_year=s.academic_year AND (ag.academic_term_id IS NULL OR ag.academic_term_id=s.academic_term_id) AND ag.status='active' JOIN school_academic_year_settings ay ON ay.school_id=s.school_id AND ay.academic_year=s.academic_year JOIN books b ON b.id=s.book_id AND b.school_id=s.school_id WHERE ls.school_id=$1 AND ls.teacher_id=$2 ORDER BY ls.scheduled_at`,[req.user.school_id,req.user.sub]);res.json(r.rows);});
app.get('/api/student/schedule',auth,allow('student'),async(req,res)=>{const r=await q(`SELECT ls.id,ls.scheduled_at,s.id AS lesson_id,s.lesson_title,s.grade,s.section,concat_ws(' — ',b.title,b.part_label) AS book_title,t.full_name AS teacher_name FROM lesson_schedule ls JOIN teacher_lesson_sessions s ON s.id=ls.lesson_id AND s.status='published' JOIN users su ON su.id=$2 AND su.school_id=s.school_id AND su.is_active=true JOIN enrollments en ON en.student_id=su.id AND en.school_id=s.school_id AND en.grade=s.grade AND (s.grade_level_id IS NULL OR en.grade_level_id=s.grade_level_id) AND en.section IS NOT DISTINCT FROM s.section AND en.academic_year=s.academic_year AND en.status='active' JOIN teacher_assignment_grades ag ON ag.assignment_id=s.assignment_id AND ag.book_id=s.book_id AND ag.grade=s.grade AND (s.grade_level_id IS NULL OR ag.grade_level_id=s.grade_level_id) AND ag.section IS NOT DISTINCT FROM s.section AND ag.academic_year=s.academic_year AND (ag.academic_term_id IS NULL OR ag.academic_term_id=s.academic_term_id) AND ag.status='active' JOIN teacher_assignments ta ON ta.id=s.assignment_id AND ta.school_id=s.school_id AND ta.teacher_id=s.teacher_id AND ta.status='active' JOIN users t ON t.id=s.teacher_id JOIN books b ON b.id=s.book_id WHERE ls.school_id=$1 AND s.grade=COALESCE(su.grade,'') AND s.section IS NOT DISTINCT FROM su.section AND EXISTS(SELECT 1 FROM school_academic_year_settings ay WHERE ay.school_id=s.school_id AND ay.academic_year=s.academic_year) ORDER BY ls.scheduled_at`,[req.user.school_id,req.user.sub]);res.json(r.rows);});

const openapi={openapi:'3.1.0',info:{title:'Unified Learning Platform API',version:'1.0.0',description:'REST API for the Arabic multi-school learning platform'},servers:[{url:'/'}],components:{securitySchemes:{bearerAuth:{type:'http',scheme:'bearer',bearerFormat:'JWT'}}},paths:{'/api/auth/login':{post:{summary:'تسجيل الدخول',requestBody:{required:true,content:{'application/json':{schema:{type:'object',properties:{login_id:{type:'string'},password:{type:'string'}},required:['login_id','password']}}}},responses:{'200':{description:'JWT'}}}},'/api/auth/change-password':{post:{security:[{bearerAuth:[]}],summary:'تغيير كلمة المرور المؤقتة',responses:{'200':{description:'تم التغيير'}}}},'/api/me':{get:{security:[{bearerAuth:[]}],summary:'بيانات المستخدم الحالي',responses:{'200':{description:'User'}}}},'/api/schools':{post:{security:[{bearerAuth:[]}],summary:'إنشاء مدرسة (super_admin)',responses:{'201':{description:'School'}}}},'/api/users':{post:{security:[{bearerAuth:[]}],summary:'إنشاء مستخدم وتوليد PIN مؤقت',responses:{'201':{description:'User and one-time PIN'}}}},'/api/users/import-csv':{post:{security:[{bearerAuth:[]}],summary:'استيراد الطلاب من CSV مع PIN مؤقت',responses:{'201':{description:'Created and failed rows'}}}},'/api/users/{id}/reset-pin':{post:{security:[{bearerAuth:[]}],summary:'إعادة توليد PIN',responses:{'200':{description:'One-time PIN'}}}},'/api/books':{get:{security:[{bearerAuth:[]}],summary:'الكتب المتاحة'},post:{security:[{bearerAuth:[]}],summary:'إضافة كتاب مركزي'}},'/api/books/{id}/chunks':{post:{security:[{bearerAuth:[]}],summary:'إضافة نص درس مع رقم الصفحة'}},'/api/teacher/assignments':{post:{security:[{bearerAuth:[]}],summary:'ربط معلم بكتاب وصف'}},'/api/teacher/curriculum':{put:{security:[{bearerAuth:[]}],summary:'تحديث الوحدة النشطة وتوجيه المعلم عبر Upsert'}},'/health':{get:{summary:'فحص صحة الخدمة'}}}};

/* Assessments: separate online and paper exam workflows, scoped to current school year and active enrollment. */
app.get('/api/teacher/assessments',auth,allow('teacher'),async(req,res)=>{
 const r=await q(`SELECT a.*,(SELECT count(*) FROM assessment_questions x WHERE x.assessment_id=a.id)::int AS question_count,(SELECT count(*) FROM assessment_attempts t WHERE t.assessment_id=a.id)::int AS attempt_count,(SELECT count(*) FROM assessment_results z WHERE z.assessment_id=a.id)::int AS result_count FROM assessments a WHERE a.school_id=$1 AND a.teacher_id=$2 ORDER BY a.academic_year DESC,a.created_at DESC`,[req.user.school_id,req.user.sub]);
 res.json(r.rows);
});
app.post('/api/teacher/assessments',auth,allow('teacher'),async(req,res)=>{
 const b=req.body||{}, questions=b.questions;
 const allowedTypes=['multiple_choice','true_false','short_answer','essay'];
 if(!b.assignment_id||!b.book_id||!b.grade||!b.academic_term_id||!['monthly','midterm','final'].includes(b.assessment_type)||typeof b.title!=='string'||!b.title.trim()||b.title.length>240||!['online','paper','both'].includes(b.delivery_mode||'online')||!Array.isArray(questions)||questions.length>100||((b.delivery_mode||'online')!=='paper'&&questions.length<1))return res.status(400).json({error:'invalid_assessment_payload'});
 const maxScore=Number(b.max_score??100), duration=b.duration_minutes==null?null:Number(b.duration_minutes), attempts=Number(b.max_attempts??1);
 if(!Number.isFinite(maxScore)||maxScore<=0||maxScore>100000||!Number.isInteger(attempts)||attempts<1||attempts>10||(duration!==null&&(!Number.isInteger(duration)||duration<1||duration>600)))return res.status(400).json({error:'invalid_assessment_settings'});
 if(b.starts_at&&!Number.isFinite(Date.parse(b.starts_at))||b.ends_at&&!Number.isFinite(Date.parse(b.ends_at))||b.starts_at&&b.ends_at&&Date.parse(b.ends_at)<=Date.parse(b.starts_at))return res.status(400).json({error:'invalid_assessment_dates'});
 let points=0;
 for(let i=0;i<questions.length;i++){const x=questions[i];if(!x||typeof x.question_text!=='string'||!x.question_text.trim()||x.question_text.length>5000||!allowedTypes.includes(x.question_type)||!Number.isFinite(Number(x.points))||Number(x.points)<=0)return res.status(400).json({error:'invalid_assessment_question',question:i+1});if(x.question_type==='multiple_choice'&&(!Array.isArray(x.options)||x.options.length<2||x.options.length>8||x.options.some(o=>typeof o!=='string'||!o.trim()||o.length>300)||typeof x.correct_answer!=='string'||!x.options.includes(x.correct_answer)))return res.status(400).json({error:'invalid_question_options_or_answer',question:i+1});if(x.question_type==='true_false'&&!['true','false'].includes(String(x.correct_answer)))return res.status(400).json({error:'invalid_true_false_answer',question:i+1});points+=Number(x.points);}
 if(questions.length&&points>maxScore)return res.status(400).json({error:'question_points_exceed_max_score'});
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const scope=await client.query(`SELECT ag.book_id,ag.grade,ag.grade_level_id,ag.section,ag.academic_year FROM teacher_assignments ta JOIN teacher_assignment_grades ag ON ag.assignment_id=ta.id JOIN school_academic_year_settings ay ON ay.school_id=ta.school_id AND ay.academic_year=ag.academic_year JOIN books bk ON bk.id=ag.book_id AND bk.school_id=ta.school_id WHERE ta.id=$1 AND ta.school_id=$2 AND ta.teacher_id=$3 AND ta.status='active' AND ag.status='active' AND ag.book_id=$4 AND ag.grade=$5 AND ag.section IS NOT DISTINCT FROM $6 AND (ag.grade_level_id IS NOT DISTINCT FROM $7) AND (ag.academic_term_id IS NULL OR ag.academic_term_id=$8) FOR SHARE OF ta,ag`,[b.assignment_id,req.user.school_id,req.user.sub,b.book_id,b.grade,b.section||null,b.grade_level_id||null,b.academic_term_id]);
  if(!scope.rowCount){await client.query('ROLLBACK');return res.status(403).json({error:'assignment_scope_not_available'});}
   const academicTerm=await client.query("SELECT id,name FROM school_academic_terms WHERE id=$1 AND school_id=$2 AND academic_year=$3 AND status='open' FOR SHARE",[b.academic_term_id,req.user.school_id,scope.rows[0].academic_year]);
   if(!academicTerm.rowCount){await client.query('ROLLBACK');return res.status(409).json({error:'academic_term_not_open_or_not_in_year'});}
  const a=await client.query(`INSERT INTO assessments(school_id,academic_year,teacher_id,assignment_id,book_id,grade,grade_level_id,section,assessment_type,period_label,term,title,instructions,delivery_mode,duration_minutes,max_score,max_attempts,starts_at,ends_at,status,academic_term_id) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21) RETURNING *`,[req.user.school_id,scope.rows[0].academic_year,req.user.sub,b.assignment_id,b.book_id,b.grade,scope.rows[0].grade_level_id,b.section||null,b.assessment_type,String(b.period_label||'').slice(0,80),academicTerm.rows[0].name,b.title.trim(),String(b.instructions||'').slice(0,8000),b.delivery_mode||'online',duration,maxScore,attempts,b.starts_at||null,b.ends_at||null,b.status==='published'?'published':'draft',academicTerm.rows[0].id]);
  for(let i=0;i<questions.length;i++){const x=questions[i];await client.query(`INSERT INTO assessment_questions(assessment_id,question_text,question_type,options,correct_answer,points,position) VALUES($1,$2,$3,$4::jsonb,$5,$6,$7)`,[a.rows[0].id,x.question_text.trim(),x.question_type,JSON.stringify(x.options||[]),x.correct_answer==null?null:String(x.correct_answer),Number(x.points),i+1]);}
  await client.query('COMMIT');res.status(201).json({assessment:a.rows[0]});
 }catch(e){await client.query('ROLLBACK');console.error(e);res.status(500).json({error:'assessment_create_failed'});}finally{client.release();}
});
app.get('/api/teacher/assessments/:id/results',auth,allow('teacher'),async(req,res)=>{
 const a=await q(`SELECT id,grade,section,academic_year,max_score,delivery_mode FROM assessments a WHERE a.id=$1 AND a.school_id=$2 AND a.teacher_id=$3`,[req.params.id,req.user.school_id,req.user.sub]);
 if(!a.rowCount)return res.status(404).json({error:'assessment_not_found'});
 const r=await q(`SELECT u.id AS student_id,u.full_name,aa.grade_snapshot AS grade,aa.section_snapshot AS section,z.id AS result_id,z.score,z.max_score,z.result_source,z.feedback,z.recorded_at,z.teacher_approved,z.teacher_approved_by,z.teacher_approved_at FROM assessment_audience aa JOIN users u ON u.id=aa.student_id AND u.school_id=aa.school_id AND u.role='student' AND u.is_active=true LEFT JOIN assessment_results z ON z.assessment_id=aa.assessment_id AND z.student_id=u.id AND z.school_id=aa.school_id AND z.academic_year=aa.academic_year WHERE aa.assessment_id=$1 AND aa.school_id=$2 AND aa.academic_year=$3 ORDER BY u.full_name`,[req.params.id,req.user.school_id,a.rows[0].academic_year]);
 res.json({assessment:a.rows[0],students:r.rows});
});
app.post('/api/teacher/assessments/:id/results/:studentId/approve',auth,allow('teacher'),async(req,res)=>{
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const result=await client.query(`SELECT z.id
   FROM assessment_results z
   JOIN assessments a ON a.id=z.assessment_id AND a.school_id=z.school_id AND a.academic_year=z.academic_year
   JOIN assessment_audience aa ON aa.assessment_id=a.id AND aa.school_id=z.school_id AND aa.academic_year=z.academic_year AND aa.student_id=z.student_id
   WHERE a.id=$1 AND a.school_id=$2 AND a.teacher_id=$3 AND z.student_id=$4
   FOR UPDATE OF z,a`,[req.params.id,req.user.school_id,req.user.sub,req.params.studentId]);
  if(!result.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'assessment_result_not_found'});}
  const approved=await client.query(`UPDATE assessment_results SET teacher_approved=true,teacher_approved_by=$1,teacher_approved_at=now(),updated_at=now() WHERE id=$2 RETURNING id,teacher_approved,teacher_approved_at`,[req.user.sub,result.rows[0].id]);
  await client.query('COMMIT');res.json(approved.rows[0]);
 }catch(e){await client.query('ROLLBACK');console.error(e);res.status(500).json({error:'assessment_result_approval_failed'});}finally{client.release();}
});
app.post('/api/teacher/assessments/:id/paper-results',auth,allow('teacher'),async(req,res)=>{
 const entries=req.body?.results;
 if(!Array.isArray(entries)||!entries.length||entries.length>500||new Set(entries.map(x=>x?.student_id)).size!==entries.length||entries.some(x=>!x||typeof x.student_id!=='string'||!Number.isFinite(Number(x.score))||typeof (x.feedback||'')!=='string'||String(x.feedback||'').length>5000))return res.status(400).json({error:'invalid_paper_results'});
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const a=await client.query(`SELECT a.* FROM assessments a WHERE a.id=$1 AND a.school_id=$2 AND a.teacher_id=$3 AND a.status IN ('published','closed') AND a.delivery_mode IN ('paper','both') FOR UPDATE OF a`,[req.params.id,req.user.school_id,req.user.sub]);
  if(!a.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'paper_assessment_not_found'});}
  const saved=[];
  for(const x of entries){const score=Number(x.score);if(score<0||score>a.rows[0].max_score){await client.query('ROLLBACK');return res.status(400).json({error:'score_out_of_range',student_id:x.student_id});}
   const student=await client.query(`SELECT u.id FROM assessment_audience aa JOIN users u ON u.id=aa.student_id AND u.school_id=aa.school_id WHERE aa.assessment_id=$3 AND aa.school_id=$2 AND aa.academic_year=$4 AND aa.student_id=$1 AND u.role='student' AND u.is_active=true`,[x.student_id,req.user.school_id,a.rows[0].id,a.rows[0].academic_year]);
   if(!student.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'student_not_in_assessment_class',student_id:x.student_id});}
   const z=await client.query(`INSERT INTO assessment_results(assessment_id,school_id,academic_year,student_id,result_source,score,max_score,feedback,recorded_by,teacher_approved,teacher_approved_by,teacher_approved_at) VALUES($1,$2,$3,$4,'paper',$5,$6,$7,$8,true,$8,now()) ON CONFLICT(assessment_id,student_id) DO UPDATE SET attempt_id=NULL,result_source='paper',score=EXCLUDED.score,max_score=EXCLUDED.max_score,feedback=EXCLUDED.feedback,recorded_by=EXCLUDED.recorded_by,teacher_approved=true,teacher_approved_by=EXCLUDED.teacher_approved_by,teacher_approved_at=now(),recorded_at=now(),updated_at=now() RETURNING id,student_id,score,max_score,result_source,teacher_approved`,[a.rows[0].id,req.user.school_id,a.rows[0].academic_year,x.student_id,score,a.rows[0].max_score,String(x.feedback||''),req.user.sub]);
   saved.push(z.rows[0]);
  }
  await client.query('COMMIT');res.json({saved});
 }catch(e){await client.query('ROLLBACK');console.error(e);res.status(500).json({error:'paper_results_save_failed'});}finally{client.release();}
});
app.get('/api/teacher/assessments/:id/attempts',auth,allow('teacher'),async(req,res)=>{
 const access=await q(`SELECT a.id FROM assessments a WHERE a.id=$1 AND a.school_id=$2 AND a.teacher_id=$3`,[req.params.id,req.user.school_id,req.user.sub]);
 if(!access.rowCount)return res.status(404).json({error:'assessment_not_found'});
 const r=await q(`SELECT t.id AS attempt_id,t.student_id,u.full_name,t.attempt_number,t.status,t.started_at,t.submitted_at,t.score,t.feedback,COALESCE(json_agg(json_build_object('question_id',x.id,'question_text',x.question_text,'question_type',x.question_type,'options',x.options,'correct_answer',x.correct_answer,'points',x.points,'answer_text',aa.answer_text,'awarded_points',aa.awarded_points,'feedback',aa.feedback) ORDER BY x.position) FILTER(WHERE x.id IS NOT NULL),'[]'::json) AS answers FROM assessment_attempts t JOIN assessments a ON a.id=t.assessment_id JOIN assessment_audience audience ON audience.assessment_id=t.assessment_id AND audience.school_id=t.school_id AND audience.academic_year=t.academic_year AND audience.student_id=t.student_id JOIN users u ON u.id=t.student_id AND u.school_id=t.school_id LEFT JOIN assessment_questions x ON x.assessment_id=a.id LEFT JOIN assessment_answers aa ON aa.attempt_id=t.id AND aa.question_id=x.id WHERE t.assessment_id=$1 AND t.school_id=$2 GROUP BY t.id,u.full_name ORDER BY t.submitted_at DESC NULLS LAST`,[req.params.id,req.user.school_id]);
 res.json(r.rows);
});
app.post('/api/teacher/assessments/attempts/:id/grade',auth,allow('teacher'),async(req,res)=>{
 const score=Number(req.body?.score),feedback=req.body?.feedback||'';
 if(!Number.isFinite(score)||score<0||typeof feedback!=='string'||feedback.length>5000)return res.status(400).json({error:'invalid_assessment_grade'});
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const t=await client.query(`SELECT t.id,t.assessment_id,t.student_id,t.school_id,t.academic_year,a.max_score FROM assessment_attempts t JOIN assessments a ON a.id=t.assessment_id JOIN assessment_audience audience ON audience.assessment_id=t.assessment_id AND audience.school_id=t.school_id AND audience.academic_year=t.academic_year AND audience.student_id=t.student_id WHERE t.id=$1 AND t.school_id=$2 AND a.teacher_id=$3 AND t.status='submitted' FOR UPDATE OF t,a`,[req.params.id,req.user.school_id,req.user.sub]);
  if(!t.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'attempt_not_found_or_not_submitted'});}
  if(score>Number(t.rows[0].max_score)){await client.query('ROLLBACK');return res.status(400).json({error:'score_out_of_range'});}
  await client.query(`UPDATE assessment_attempts SET score=$1,feedback=$2,status='graded',graded_by=$3,graded_at=now() WHERE id=$4`,[score,feedback,req.user.sub,req.params.id]);
  const z=await client.query(`INSERT INTO assessment_results(assessment_id,school_id,academic_year,student_id,attempt_id,result_source,score,max_score,feedback,recorded_by,teacher_approved,teacher_approved_by,teacher_approved_at) VALUES($1,$2,$3,$4,$5,'online',$6,$7,$8,$9,true,$9,now()) ON CONFLICT(assessment_id,student_id) DO UPDATE SET attempt_id=EXCLUDED.attempt_id,result_source='online',score=EXCLUDED.score,max_score=EXCLUDED.max_score,feedback=EXCLUDED.feedback,recorded_by=EXCLUDED.recorded_by,teacher_approved=true,teacher_approved_by=EXCLUDED.teacher_approved_by,teacher_approved_at=now(),recorded_at=now(),updated_at=now() RETURNING id,score,max_score,result_source,teacher_approved`,[t.rows[0].assessment_id,t.rows[0].school_id,t.rows[0].academic_year,t.rows[0].student_id,req.params.id,score,t.rows[0].max_score,feedback,req.user.sub]);
  await client.query('COMMIT');res.json(z.rows[0]);
 }catch(e){await client.query('ROLLBACK');console.error(e);res.status(500).json({error:'assessment_grade_failed'});}finally{client.release();}
});
app.get('/api/student/assessments',auth,allow('student'),async(req,res)=>{
 const r=await q(`SELECT a.id,a.assessment_type,a.period_label,a.term,a.title,a.instructions,a.delivery_mode,a.duration_minutes,a.max_score,a.max_attempts,a.starts_at,a.ends_at,a.status,concat_ws(' — ',b.title,b.part_label) AS book_title,(SELECT count(*) FROM assessment_questions x WHERE x.assessment_id=a.id)::int AS question_count,t.id AS latest_attempt_id,t.status AS attempt_status,CASE WHEN z.teacher_approved IS TRUE THEN z.score ELSE NULL END AS score,CASE WHEN z.teacher_approved IS TRUE THEN z.max_score ELSE NULL END AS result_max_score,CASE WHEN z.teacher_approved IS TRUE THEN z.result_source ELSE NULL END AS result_source FROM assessments a JOIN books b ON b.id=a.book_id AND b.school_id=a.school_id JOIN users u ON u.id=$2 AND u.school_id=a.school_id AND u.role='student' AND u.is_active=true JOIN assessment_audience aa ON aa.assessment_id=a.id AND aa.school_id=a.school_id AND aa.academic_year=a.academic_year AND aa.student_id=u.id LEFT JOIN LATERAL(SELECT id,status FROM assessment_attempts WHERE assessment_id=a.id AND student_id=u.id ORDER BY attempt_number DESC LIMIT 1)t ON true LEFT JOIN assessment_results z ON z.assessment_id=a.id AND z.student_id=u.id WHERE a.school_id=$1 AND a.status IN ('published','closed','archived') ORDER BY a.academic_year DESC,a.starts_at NULLS FIRST,a.created_at DESC`,[req.user.school_id,req.user.sub]);
 res.json(r.rows);
});
app.get('/api/student/assessments/:id',auth,allow('student'),async(req,res)=>{
 const a=await q(`SELECT a.id,a.assessment_type,a.period_label,a.term,a.title,a.instructions,a.delivery_mode,a.duration_minutes,a.max_score,a.max_attempts,a.starts_at,a.ends_at,a.grade,a.section,(a.delivery_mode IN ('online','both') AND (a.starts_at IS NULL OR a.starts_at<=now()) AND (a.ends_at IS NULL OR a.ends_at>now())) AS questions_available,concat_ws(' — ',b.title,b.part_label) AS book_title,t.id AS latest_attempt_id,t.status AS attempt_status,CASE WHEN z.teacher_approved IS TRUE THEN z.score ELSE NULL END AS score,CASE WHEN z.teacher_approved IS TRUE THEN z.max_score ELSE NULL END AS result_max_score,CASE WHEN z.teacher_approved IS TRUE THEN z.feedback ELSE NULL END AS result_feedback,z.teacher_approved,COALESCE(er.approved,false) AS email_release_approved FROM assessments a JOIN books b ON b.id=a.book_id AND b.school_id=a.school_id JOIN users u ON u.id=$3 AND u.school_id=a.school_id AND u.role='student' AND u.is_active=true JOIN assessment_audience aa ON aa.assessment_id=a.id AND aa.school_id=a.school_id AND aa.academic_year=a.academic_year AND aa.student_id=u.id LEFT JOIN LATERAL(SELECT id,status FROM assessment_attempts WHERE assessment_id=a.id AND student_id=u.id ORDER BY attempt_number DESC LIMIT 1)t ON true LEFT JOIN assessment_results z ON z.assessment_id=a.id AND z.student_id=u.id LEFT JOIN assessment_email_releases er ON er.assessment_id=a.id AND er.school_id=a.school_id WHERE a.id=$1 AND a.school_id=$2 AND a.status IN ('published','closed','archived')`,[req.params.id,req.user.school_id,req.user.sub]);
 if(!a.rowCount)return res.status(404).json({error:'assessment_not_found'});
 const qs=a.rows[0].questions_available?await q(`SELECT id,question_text,question_type,options,points,position FROM assessment_questions WHERE assessment_id=$1 ORDER BY position`,[req.params.id]):{rows:[]};
 res.json({...a.rows[0],questions:qs.rows});
});
app.post('/api/student/assessments/:id/start',auth,allow('student'),async(req,res)=>{
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  await client.query('SELECT id FROM users WHERE id=$1 FOR UPDATE',[req.user.sub]);
  const a=await client.query(`SELECT a.* FROM assessments a JOIN users u ON u.id=$3 AND u.school_id=a.school_id AND u.role='student' AND u.is_active=true JOIN enrollments en ON en.school_id=a.school_id AND en.student_id=u.id AND en.academic_year=a.academic_year AND en.grade=a.grade AND (a.grade_level_id IS NULL OR en.grade_level_id=a.grade_level_id) AND en.section IS NOT DISTINCT FROM a.section AND en.status='active' JOIN assessment_audience aa ON aa.assessment_id=a.id AND aa.school_id=a.school_id AND aa.academic_year=a.academic_year AND aa.student_id=u.id JOIN school_academic_year_settings ay ON ay.school_id=a.school_id AND ay.academic_year=a.academic_year WHERE a.id=$1 AND a.school_id=$2 AND a.status='published' AND a.delivery_mode IN ('online','both') AND (a.starts_at IS NULL OR a.starts_at<=now()) AND (a.ends_at IS NULL OR a.ends_at>now()) FOR SHARE OF a,u,en`,[req.params.id,req.user.school_id,req.user.sub]);
  if(!a.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'assessment_not_available'});}
  const existing=await client.query(`SELECT id,attempt_number,started_at FROM assessment_attempts WHERE assessment_id=$1 AND student_id=$2 AND status='in_progress' ORDER BY attempt_number DESC LIMIT 1 FOR UPDATE`,[req.params.id,req.user.sub]);
  if(existing.rowCount){await client.query('COMMIT');return res.json({attempt:existing.rows[0],resumed:true});}
  const last=await client.query(`SELECT COALESCE(MAX(attempt_number),0)::int AS n FROM assessment_attempts WHERE assessment_id=$1 AND student_id=$2`,[req.params.id,req.user.sub]);
  const number=last.rows[0].n+1;
  if(number>Number(a.rows[0].max_attempts)){await client.query('ROLLBACK');return res.status(409).json({error:'attempt_limit_reached'});}
  const t=await client.query(`INSERT INTO assessment_attempts(assessment_id,school_id,academic_year,student_id,attempt_number,status) VALUES($1,$2,$3,$4,$5,'in_progress') RETURNING id,attempt_number,started_at,status`,[a.rows[0].id,req.user.school_id,a.rows[0].academic_year,req.user.sub,number]);
  await client.query('COMMIT');res.status(201).json({attempt:t.rows[0],duration_minutes:a.rows[0].duration_minutes});
 }catch(e){await client.query('ROLLBACK');console.error(e);res.status(500).json({error:'assessment_start_failed'});}finally{client.release();}
});
app.post('/api/student/assessments/:id/submit',auth,allow('student'),async(req,res)=>{
 const answers=req.body?.answers,attemptId=req.body?.attempt_id;
 if(typeof attemptId!=='string'||!Array.isArray(answers)||!answers.length||answers.length>100||answers.some(x=>!x||typeof x.question_id!=='string'||typeof x.answer_text!=='string'||x.answer_text.length>5000)||new Set(answers.map(x=>x.question_id)).size!==answers.length)return res.status(400).json({error:'invalid_assessment_answers'});
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const a=await client.query(`SELECT a.*,t.id AS attempt_id,t.attempt_number,t.started_at,t.status AS attempt_status FROM assessments a JOIN users u ON u.id=$3 AND u.school_id=a.school_id AND u.role='student' AND u.is_active=true JOIN assessment_audience aa ON aa.assessment_id=a.id AND aa.school_id=a.school_id AND aa.academic_year=a.academic_year AND aa.student_id=u.id JOIN assessment_attempts t ON t.assessment_id=a.id AND t.student_id=u.id AND t.school_id=a.school_id AND t.academic_year=a.academic_year WHERE a.id=$1 AND a.school_id=$2 AND t.id=$4 AND a.status='published' AND t.status='in_progress' AND a.delivery_mode IN ('online','both') FOR UPDATE OF a,t`,[req.params.id,req.user.school_id,req.user.sub,attemptId]);
  if(!a.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'assessment_attempt_not_available'});}
  const exam=a.rows[0];
  if(exam.ends_at&&Date.parse(exam.ends_at)<=Date.now()){await client.query('ROLLBACK');return res.status(409).json({error:'assessment_closed'});}
  if(exam.duration_minutes&&Date.now()-Date.parse(exam.started_at)>Number(exam.duration_minutes)*60000+30000){await client.query('ROLLBACK');return res.status(409).json({error:'assessment_time_expired'});}
  const qs=await client.query(`SELECT id,question_type,correct_answer,points FROM assessment_questions WHERE assessment_id=$1 ORDER BY position FOR SHARE`,[req.params.id]);
  const valid=new Map(qs.rows.map(x=>[x.id,x]));
  if(!valid.size||answers.length!==valid.size||answers.some(x=>!valid.has(x.question_id))){await client.query('ROLLBACK');return res.status(400).json({error:'answers_must_cover_all_questions'});}
  let autoScore=0,hasManual=false;
  for(const x of answers){const question=valid.get(x.question_id);if(['multiple_choice','true_false'].includes(question.question_type)){autoScore+=String(x.answer_text).trim()===String(question.correct_answer)?Number(question.points):0;}else hasManual=true;}
  for(const x of answers){const question=valid.get(x.question_id);const awarded=['multiple_choice','true_false'].includes(question.question_type)?(String(x.answer_text).trim()===String(question.correct_answer)?Number(question.points):0):null;await client.query(`INSERT INTO assessment_answers(attempt_id,question_id,answer_text,awarded_points) VALUES($1,$2,$3,$4)`,[attemptId,x.question_id,x.answer_text,awarded]);}
  const finalStatus=hasManual?'submitted':'graded';
  await client.query(`UPDATE assessment_attempts SET status=$1,submitted_at=now(),score=$2 WHERE id=$3`,[finalStatus,hasManual?null:autoScore,attemptId]);
  let result=null;
  if(!hasManual){const z=await client.query(`INSERT INTO assessment_results(assessment_id,school_id,academic_year,student_id,attempt_id,result_source,score,max_score,recorded_by,teacher_approved) VALUES($1,$2,$3,$4,$5,'online',$6,$7,$8,false) ON CONFLICT(assessment_id,student_id) DO UPDATE SET attempt_id=EXCLUDED.attempt_id,result_source='online',score=EXCLUDED.score,max_score=EXCLUDED.max_score,feedback='',recorded_by=EXCLUDED.recorded_by,teacher_approved=false,teacher_approved_by=NULL,teacher_approved_at=NULL,recorded_at=now(),updated_at=now() RETURNING score,max_score,teacher_approved`,[exam.id,req.user.school_id,exam.academic_year,req.user.sub,attemptId,autoScore,exam.max_score,req.user.sub]);result=z.rows[0];}
  await client.query('COMMIT');res.status(201).json({attempt:{id:attemptId,status:finalStatus,submitted_at:new Date().toISOString()},result,awaiting_teacher_review:hasManual});
 }catch(e){await client.query('ROLLBACK');console.error(e);res.status(500).json({error:'assessment_submit_failed'});}finally{client.release();}
});
app.post('/api/student/assessments/:id/email-result',auth,allow('student'),async(req,res)=>{
 const email=typeof req.body?.email==='string'?req.body.email.trim():'';
 if(email.length>254||!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))return res.status(400).json({error:'valid_email_required'});
 const client=await pool.connect();let logId=null,result=null;
 try{
  await client.query('BEGIN');
  const found=await client.query(`SELECT z.id AS result_id,z.score,z.max_score,z.feedback,z.academic_year,z.recorded_at,
   a.id AS assessment_id,a.assessment_type,a.title,a.period_label,a.term,a.grade,a.section,concat_ws(' — ',b.title,b.part_label) AS book_title,
   u.full_name AS student_name,s.name AS school_name
   FROM assessment_results z
   JOIN assessments a ON a.id=z.assessment_id AND a.school_id=z.school_id AND a.academic_year=z.academic_year
   JOIN books b ON b.id=a.book_id AND b.school_id=a.school_id
   JOIN users u ON u.id=z.student_id AND u.school_id=z.school_id AND u.role='student' AND u.is_active=true
   JOIN schools s ON s.id=z.school_id
   JOIN assessment_email_releases er ON er.assessment_id=a.id AND er.school_id=a.school_id AND er.approved=true
   JOIN assessment_audience aa ON aa.assessment_id=a.id AND aa.school_id=z.school_id AND aa.academic_year=z.academic_year AND aa.student_id=z.student_id
   WHERE z.teacher_approved=true AND a.id=$1 AND z.student_id=$2 AND z.school_id=$3 AND a.assessment_type IN ('midterm','final')`,
   [req.params.id,req.user.sub,req.user.school_id]);
  if(!found.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'approved_result_not_found'});}
  result=found.rows[0];
  await client.query('SELECT pg_advisory_xact_lock(hashtext($1))',[result.result_id]);
  const previous=await client.query("SELECT id FROM assessment_email_delivery_logs WHERE result_id=$1 AND status IN ('queued','sent') LIMIT 1",[result.result_id]);
  if(previous.rowCount){await client.query('ROLLBACK');return res.status(409).json({error:'result_email_already_sent_or_processing'});}
  const inserted=await client.query(`INSERT INTO assessment_email_delivery_logs(assessment_id,result_id,school_id,student_id,status,provider)
   VALUES($1,$2,$3,$4,'queued','brevo') RETURNING id`,
   [result.assessment_id,result.result_id,req.user.school_id,req.user.sub]);
  logId=inserted.rows[0].id;
  await client.query('COMMIT');
 }catch(e){await client.query('ROLLBACK');console.error('assessment_email_request_failed',e);return res.status(500).json({error:'email_request_failed'});}finally{client.release();}
 const apiKey=process.env.BREVO_API_KEY,sender=process.env.BREVO_SENDER_EMAIL;
 if(!apiKey||!sender){
  await q("UPDATE assessment_email_delivery_logs SET status='failed',failure_code='provider_not_configured' WHERE id=$1",[logId]);
  return res.status(503).json({error:'email_provider_not_configured'});
 }
 const safe=(v)=>String(v??'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
 const typeLabel=result.assessment_type==='midterm'?'الاختبار النصفي':'الاختبار النهائي';
 const htmlContent='<div dir="rtl" style="font-family:Arial,sans-serif"><h2>نتيجة '+safe(typeLabel)+'</h2><p>الطالب: '+safe(result.student_name)+'</p><p>المدرسة: '+safe(result.school_name)+'</p><p>العام الدراسي: '+safe(result.academic_year)+'</p><p>الصف: '+safe(result.grade)+' · الشعبة: '+safe(result.section||'—')+'</p><p>المقرر: '+safe(result.book_title)+'</p><p>الاختبار: '+safe(result.title)+'</p><h3>النتيجة: '+safe(result.score)+' من '+safe(result.max_score)+'</h3><p>ملاحظات المعلم: '+safe(result.feedback||'لا توجد')+'</p></div>';
 try{
  const response=await fetch((process.env.NODE_ENV==='test'&&process.env.BREVO_API_URL)||'https://api.brevo.com/v3/smtp/email',{method:'POST',headers:{'accept':'application/json','api-key':apiKey,'content-type':'application/json'},body:JSON.stringify({sender:{email:sender,name:process.env.BREVO_SENDER_NAME||'المنصة التعليمية'},to:[{email}],subject:'نتيجة '+typeLabel+' - '+result.academic_year,htmlContent})});
  let payload={};try{payload=await response.json();}catch{}
  if(!response.ok){await q("UPDATE assessment_email_delivery_logs SET status='failed',failure_code=$2 WHERE id=$1",[logId,'provider_http_'+response.status]);return res.status(502).json({error:'email_delivery_failed'});}
  await q("UPDATE assessment_email_delivery_logs SET status='sent',provider_message_id=$2,sent_at=now(),failure_code=NULL WHERE id=$1",[logId,typeof payload.messageId==='string'?payload.messageId:null]);
  res.json({status:'sent'});
 }catch(e){await q("UPDATE assessment_email_delivery_logs SET status='failed',failure_code='provider_request_error' WHERE id=$1",[logId]);res.status(502).json({error:'email_delivery_failed'});}
});
app.get('/api/student/assessment-results',auth,allow('student'),async(req,res)=>{
 const r=await q(`SELECT z.id,z.academic_year,z.score,z.max_score,z.result_source,z.feedback,z.recorded_at,a.assessment_type,a.period_label,a.term,a.title,concat_ws(' — ',b.title,b.part_label) AS book_title FROM assessment_results z JOIN assessments a ON a.id=z.assessment_id AND a.school_id=z.school_id AND a.academic_year=z.academic_year JOIN assessment_audience aa ON aa.assessment_id=a.id AND aa.school_id=z.school_id AND aa.academic_year=z.academic_year AND aa.student_id=z.student_id JOIN books b ON b.id=a.book_id AND b.school_id=a.school_id WHERE z.school_id=$1 AND z.student_id=$2 AND z.teacher_approved IS TRUE ORDER BY z.academic_year DESC,z.recorded_at DESC`,[req.user.school_id,req.user.sub]);
 res.json(r.rows);
});

/* Lesson homework: exact school, assignment, teacher and student-section scoping. */
app.get('/api/teacher/homework',auth,allow('teacher'),async(req,res)=>{
 const r=await q(`SELECT h.*,s.lesson_title,s.grade,s.section,concat_ws(' — ',b.title,b.part_label) AS book_title,(SELECT count(*) FROM homework_questions qn WHERE qn.homework_id=h.id)::int AS question_count,(SELECT count(*) FROM homework_submissions hs WHERE hs.homework_id=h.id)::int AS submission_count FROM lesson_homework h JOIN teacher_lesson_sessions s ON s.id=h.lesson_id AND s.school_id=h.school_id AND s.assignment_id=h.assignment_id AND s.teacher_id=h.teacher_id JOIN teacher_assignments ta ON ta.id=h.assignment_id AND ta.school_id=h.school_id AND ta.teacher_id=h.teacher_id AND ta.status='active' JOIN teacher_assignment_grades ag ON ag.assignment_id=ta.id AND ag.book_id=s.book_id AND ag.grade=s.grade AND (s.grade_level_id IS NULL OR ag.grade_level_id=s.grade_level_id) AND ag.section IS NOT DISTINCT FROM s.section AND ag.academic_year=s.academic_year AND (ag.academic_term_id IS NULL OR ag.academic_term_id=s.academic_term_id) AND ag.status='active' JOIN school_academic_year_settings ay ON ay.school_id=s.school_id AND ay.academic_year=s.academic_year JOIN books b ON b.id=s.book_id AND b.school_id=h.school_id WHERE h.school_id=$1 AND h.teacher_id=$2 ORDER BY h.created_at DESC`,[req.user.school_id,req.user.sub]);res.json(r.rows);
});
app.post('/api/teacher/lessons/:id/homework',auth,allow('teacher'),async(req,res)=>{
 const {title,instructions='',due_at=null,status='draft',questions=[]}=req.body||{};
 if(typeof title!=='string'||!title.trim()||title.length>240||typeof instructions!=='string'||instructions.length>8000||!['draft','published'].includes(status)||!Array.isArray(questions)||questions.length<1||questions.length>50)return res.status(400).json({error:'invalid_homework_payload'});
 if(due_at&&!Number.isFinite(Date.parse(due_at)))return res.status(400).json({error:'invalid_due_date'});
 for(const [i,x] of questions.entries()){if(!x||typeof x.question_text!=='string'||!x.question_text.trim()||x.question_text.length>3000||!['text','multiple_choice'].includes(x.question_type||'text'))return res.status(400).json({error:'invalid_homework_question',question:i+1});if((x.question_type||'text')==='multiple_choice'&&(!Array.isArray(x.options)||x.options.length<2||x.options.length>8||x.options.some(o=>typeof o!=='string'||!o.trim()||o.length>300)))return res.status(400).json({error:'invalid_question_options',question:i+1});}
 const client=await pool.connect();try{await client.query('BEGIN');const lesson=await client.query(`SELECT s.id,s.assignment_id FROM teacher_lesson_sessions s JOIN teacher_assignments ta ON ta.id=s.assignment_id AND ta.school_id=s.school_id AND ta.teacher_id=s.teacher_id AND ta.status='active' JOIN teacher_assignment_grades ag ON ag.assignment_id=ta.id AND ag.book_id=s.book_id AND ag.grade=s.grade AND (s.grade_level_id IS NULL OR ag.grade_level_id=s.grade_level_id) AND ag.section IS NOT DISTINCT FROM s.section AND ag.academic_year=s.academic_year AND (ag.academic_term_id IS NULL OR ag.academic_term_id=s.academic_term_id) AND ag.status='active' JOIN school_academic_year_settings ay ON ay.school_id=s.school_id AND ay.academic_year=s.academic_year WHERE s.id=$1 AND s.school_id=$2 AND s.teacher_id=$3 FOR SHARE OF ta,ag`,[req.params.id,req.user.school_id,req.user.sub]);if(!lesson.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'lesson_not_found'});}const h=await client.query(`INSERT INTO lesson_homework(school_id,lesson_id,assignment_id,teacher_id,title,instructions,due_at,status) VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,[req.user.school_id,req.params.id,lesson.rows[0].assignment_id,req.user.sub,title.trim(),instructions,due_at,status]);for(let i=0;i<questions.length;i++){const x=questions[i];await client.query(`INSERT INTO homework_questions(homework_id,question_text,question_type,options,position) VALUES($1,$2,$3,$4::jsonb,$5)`,[h.rows[0].id,x.question_text.trim(),x.question_type||'text',JSON.stringify(x.question_type==='multiple_choice'?x.options:[]),i+1]);}await client.query('COMMIT');res.status(201).json({homework:h.rows[0]});}catch(e){await client.query('ROLLBACK');console.error(e);res.status(500).json({error:'homework_create_failed'});}finally{client.release();}
});
app.get('/api/teacher/homework/:id/submissions',auth,allow('teacher'),async(req,res)=>{
 // Check that the homework itself is still assigned to this teacher and exact active class.
 // The submissions query below repeats these predicates, so revocation cannot expose rows.
 const access=await q(`SELECT h.id FROM lesson_homework h JOIN teacher_lesson_sessions s ON s.id=h.lesson_id AND s.school_id=h.school_id AND s.assignment_id=h.assignment_id AND s.teacher_id=h.teacher_id JOIN teacher_assignments ta ON ta.id=h.assignment_id AND ta.school_id=h.school_id AND ta.teacher_id=h.teacher_id AND ta.status='active' JOIN teacher_assignment_grades ag ON ag.assignment_id=ta.id AND ag.book_id=s.book_id AND ag.grade=s.grade AND (s.grade_level_id IS NULL OR ag.grade_level_id=s.grade_level_id) AND ag.section IS NOT DISTINCT FROM s.section AND ag.academic_year=s.academic_year AND (ag.academic_term_id IS NULL OR ag.academic_term_id=s.academic_term_id) AND ag.status='active' JOIN school_academic_year_settings ay ON ay.school_id=s.school_id AND ay.academic_year=s.academic_year JOIN books b ON b.id=s.book_id AND b.school_id=h.school_id WHERE h.id=$1 AND h.school_id=$2 AND h.teacher_id=$3 LIMIT 1`,[req.params.id,req.user.school_id,req.user.sub]);
 if(!access.rowCount)return res.status(404).json({error:'homework_not_found'});
 const r=await q(`SELECT hs.id AS submission_id,hs.student_id,u.full_name AS student_name,hs.status,hs.submitted_at,hs.score,hs.feedback,hs.graded_at,COALESCE(json_agg(json_build_object('question_id',hq.id,'question_text',hq.question_text,'question_type',hq.question_type,'options',hq.options,'answer_text',ha.answer_text,'position',hq.position) ORDER BY hq.position) FILTER(WHERE hq.id IS NOT NULL),'[]'::json) AS answers FROM homework_submissions hs JOIN users u ON u.id=hs.student_id AND u.school_id=hs.school_id AND u.role='student' AND u.is_active=true JOIN lesson_homework h ON h.id=hs.homework_id AND h.school_id=hs.school_id JOIN teacher_lesson_sessions s ON s.id=h.lesson_id AND s.school_id=h.school_id AND s.assignment_id=h.assignment_id AND s.teacher_id=h.teacher_id JOIN teacher_assignments ta ON ta.id=h.assignment_id AND ta.school_id=h.school_id AND ta.teacher_id=h.teacher_id AND ta.status='active' JOIN teacher_assignment_grades ag ON ag.assignment_id=ta.id AND ag.book_id=s.book_id AND ag.grade=s.grade AND (s.grade_level_id IS NULL OR ag.grade_level_id=s.grade_level_id) AND ag.section IS NOT DISTINCT FROM s.section AND ag.academic_year=s.academic_year AND (ag.academic_term_id IS NULL OR ag.academic_term_id=s.academic_term_id) AND ag.status='active' JOIN school_academic_year_settings ay ON ay.school_id=s.school_id AND ay.academic_year=s.academic_year JOIN enrollments en ON en.school_id=hs.school_id AND en.student_id=hs.student_id AND en.grade=s.grade AND (s.grade_level_id IS NULL OR en.grade_level_id=s.grade_level_id) AND en.section IS NOT DISTINCT FROM s.section AND en.academic_year=s.academic_year AND en.status='active' JOIN books b ON b.id=s.book_id AND b.school_id=h.school_id LEFT JOIN homework_answers ha ON ha.submission_id=hs.id LEFT JOIN homework_questions hq ON hq.id=ha.question_id AND hq.homework_id=h.id WHERE hs.homework_id=$1 AND hs.school_id=$2 AND h.teacher_id=$3 GROUP BY hs.id,u.full_name ORDER BY hs.submitted_at DESC`,[req.params.id,req.user.school_id,req.user.sub]);res.json(r.rows);
});
app.post('/api/teacher/homework/submissions/:id/review',auth,allow('teacher'),async(req,res)=>{
 const {score,feedback=''}=req.body||{};if(score===null||score===undefined||!Number.isFinite(Number(score))||Number(score)<0||Number(score)>100||typeof feedback!=='string'||feedback.length>5000)return res.status(400).json({error:'invalid_review'});
 const r=await q(`UPDATE homework_submissions hs SET score=$1,feedback=$2,status='reviewed',graded_by=$3,graded_at=now() FROM lesson_homework h JOIN teacher_lesson_sessions s ON s.id=h.lesson_id AND s.school_id=h.school_id AND s.assignment_id=h.assignment_id AND s.teacher_id=h.teacher_id JOIN teacher_assignments ta ON ta.id=h.assignment_id AND ta.school_id=h.school_id AND ta.teacher_id=h.teacher_id AND ta.status='active' JOIN teacher_assignment_grades ag ON ag.assignment_id=ta.id AND ag.book_id=s.book_id AND ag.grade=s.grade AND (s.grade_level_id IS NULL OR ag.grade_level_id=s.grade_level_id) AND ag.section IS NOT DISTINCT FROM s.section AND ag.academic_year=s.academic_year AND (ag.academic_term_id IS NULL OR ag.academic_term_id=s.academic_term_id) AND ag.status='active' JOIN school_academic_year_settings ay ON ay.school_id=s.school_id AND ay.academic_year=s.academic_year JOIN books b ON b.id=s.book_id AND b.school_id=h.school_id WHERE hs.id=$4 AND hs.homework_id=h.id AND hs.school_id=h.school_id AND h.school_id=$5 AND h.teacher_id=$3 AND EXISTS(SELECT 1 FROM users student JOIN enrollments en ON en.school_id=student.school_id AND en.student_id=student.id WHERE student.id=hs.student_id AND student.school_id=hs.school_id AND student.role='student' AND student.is_active=true AND en.school_id=h.school_id AND en.grade=s.grade AND (s.grade_level_id IS NULL OR en.grade_level_id=s.grade_level_id) AND en.section IS NOT DISTINCT FROM s.section AND en.academic_year=s.academic_year AND en.status='active') RETURNING hs.id,hs.score,hs.feedback,hs.status,hs.graded_at`,[Number(score),feedback,req.user.sub,req.params.id,req.user.school_id]);if(!r.rowCount)return res.status(404).json({error:'submission_not_found'});res.json(r.rows[0]);
});
app.get('/api/student/homework',auth,allow('student'),async(req,res)=>{
 const r=await q(`SELECT h.id,h.lesson_id,h.title,h.instructions,h.due_at,h.created_at,s.lesson_title,concat_ws(' — ',b.title,b.part_label) AS book_title,hs.id AS submission_id,hs.status AS submission_status,hs.submitted_at,hs.score,hs.feedback,hs.graded_at,(SELECT count(*) FROM homework_questions qn WHERE qn.homework_id=h.id)::int AS question_count FROM lesson_homework h JOIN teacher_lesson_sessions s ON s.id=h.lesson_id AND s.school_id=h.school_id AND s.assignment_id=h.assignment_id AND s.teacher_id=h.teacher_id JOIN teacher_assignment_grades ag ON ag.assignment_id=s.assignment_id AND ag.book_id=s.book_id AND ag.grade=s.grade AND (s.grade_level_id IS NULL OR ag.grade_level_id=s.grade_level_id) AND ag.section IS NOT DISTINCT FROM s.section AND ag.academic_year=s.academic_year AND (ag.academic_term_id IS NULL OR ag.academic_term_id=s.academic_term_id) AND ag.status='active' JOIN teacher_assignments ta ON ta.id=s.assignment_id AND ta.school_id=s.school_id AND ta.teacher_id=s.teacher_id AND ta.status='active' JOIN books b ON b.id=s.book_id JOIN users su ON su.id=$2 AND su.school_id=h.school_id AND su.role='student' AND su.is_active=true JOIN enrollments en ON en.school_id=su.school_id AND en.student_id=su.id AND en.grade=s.grade AND (s.grade_level_id IS NULL OR en.grade_level_id=s.grade_level_id) AND en.section IS NOT DISTINCT FROM s.section AND en.academic_year=s.academic_year AND en.status='active' LEFT JOIN homework_submissions hs ON hs.homework_id=h.id AND hs.student_id=su.id AND hs.school_id=su.school_id WHERE h.school_id=$1 AND s.grade=COALESCE(su.grade,'') AND s.section IS NOT DISTINCT FROM su.section AND EXISTS(SELECT 1 FROM school_academic_year_settings ay WHERE ay.school_id=s.school_id AND ay.academic_year=s.academic_year) AND s.status='published' AND h.status='published' ORDER BY h.due_at NULLS LAST,h.created_at DESC`,[req.user.school_id,req.user.sub]);res.json(r.rows);
});
app.get('/api/student/homework/:id',auth,allow('student'),async(req,res)=>{
 const h=await q(`SELECT h.id,h.lesson_id,h.title,h.instructions,h.due_at,s.lesson_title,concat_ws(' — ',b.title,b.part_label) AS book_title,hs.id AS submission_id,hs.status AS submission_status,hs.submitted_at,hs.score,hs.feedback,hs.graded_at FROM lesson_homework h JOIN teacher_lesson_sessions s ON s.id=h.lesson_id AND s.school_id=h.school_id AND s.assignment_id=h.assignment_id AND s.teacher_id=h.teacher_id JOIN teacher_assignment_grades ag ON ag.assignment_id=s.assignment_id AND ag.book_id=s.book_id AND ag.grade=s.grade AND (s.grade_level_id IS NULL OR ag.grade_level_id=s.grade_level_id) AND ag.section IS NOT DISTINCT FROM s.section AND ag.academic_year=s.academic_year AND (ag.academic_term_id IS NULL OR ag.academic_term_id=s.academic_term_id) AND ag.status='active' JOIN teacher_assignments ta ON ta.id=s.assignment_id AND ta.school_id=s.school_id AND ta.teacher_id=s.teacher_id AND ta.status='active' JOIN books b ON b.id=s.book_id JOIN users su ON su.id=$3 AND su.school_id=h.school_id AND su.role='student' AND su.is_active=true JOIN enrollments en ON en.school_id=su.school_id AND en.student_id=su.id AND en.grade=s.grade AND (s.grade_level_id IS NULL OR en.grade_level_id=s.grade_level_id) AND en.section IS NOT DISTINCT FROM s.section AND en.academic_year=s.academic_year AND en.status='active' LEFT JOIN homework_submissions hs ON hs.homework_id=h.id AND hs.student_id=su.id AND hs.school_id=su.school_id WHERE h.id=$1 AND h.school_id=$2 AND s.grade=COALESCE(su.grade,'') AND s.section IS NOT DISTINCT FROM su.section AND EXISTS(SELECT 1 FROM school_academic_year_settings ay WHERE ay.school_id=s.school_id AND ay.academic_year=s.academic_year) AND s.status='published' AND h.status='published'`,[req.params.id,req.user.school_id,req.user.sub]);if(!h.rowCount)return res.status(404).json({error:'homework_not_found'});
 const [qs,answers]=await Promise.all([q('SELECT id,question_text,question_type,options,position FROM homework_questions WHERE homework_id=$1 ORDER BY position',[req.params.id]),h.rows[0].submission_id?q('SELECT question_id,answer_text FROM homework_answers WHERE submission_id=$1',[h.rows[0].submission_id]):Promise.resolve({rows:[]})]);res.json({...h.rows[0],questions:qs.rows,answers:answers.rows});
});
app.post('/api/student/homework/:id/submit',auth,allow('student'),async(req,res)=>{
 const answers=req.body?.answers;
 if(!Array.isArray(answers)||answers.length>50||answers.some(a=>!a||typeof a.question_id!=='string'||typeof a.answer_text!=='string'||a.answer_text.length>5000))return res.status(400).json({error:'invalid_answers'});
 const client=await pool.connect();
 try{
  await client.query('BEGIN');
  const h=await client.query(`SELECT h.id FROM lesson_homework h JOIN teacher_lesson_sessions s ON s.id=h.lesson_id AND s.school_id=h.school_id AND s.assignment_id=h.assignment_id AND s.teacher_id=h.teacher_id JOIN teacher_assignment_grades ag ON ag.assignment_id=s.assignment_id AND ag.book_id=s.book_id AND ag.grade=s.grade AND (s.grade_level_id IS NULL OR ag.grade_level_id=s.grade_level_id) AND ag.section IS NOT DISTINCT FROM s.section AND ag.academic_year=s.academic_year AND (ag.academic_term_id IS NULL OR ag.academic_term_id=s.academic_term_id) AND ag.status='active' JOIN teacher_assignments ta ON ta.id=s.assignment_id AND ta.school_id=s.school_id AND ta.teacher_id=s.teacher_id AND ta.status='active' JOIN users su ON su.id=$3 AND su.school_id=h.school_id AND su.role='student' AND su.is_active=true JOIN enrollments en ON en.school_id=su.school_id AND en.student_id=su.id AND en.grade=s.grade AND (s.grade_level_id IS NULL OR en.grade_level_id=s.grade_level_id) AND en.section IS NOT DISTINCT FROM s.section AND en.academic_year=s.academic_year AND en.status='active' WHERE h.id=$1 AND h.school_id=$2 AND s.grade=COALESCE(su.grade,'') AND s.section IS NOT DISTINCT FROM su.section AND EXISTS(SELECT 1 FROM school_academic_year_settings ay WHERE ay.school_id=s.school_id AND ay.academic_year=s.academic_year) AND s.status='published' AND h.status='published' AND (h.due_at IS NULL OR h.due_at>=now()) FOR SHARE OF h,s,ag,ta,su,en`,[req.params.id,req.user.school_id,req.user.sub]);
  if(!h.rowCount){await client.query('ROLLBACK');return res.status(404).json({error:'homework_not_available'});}
  const qs=await client.query('SELECT id FROM homework_questions WHERE homework_id=$1 FOR SHARE',[req.params.id]);
  const valid=new Set(qs.rows.map(x=>x.id));
  if(answers.length!==valid.size||answers.some(a=>!valid.has(a.question_id))||new Set(answers.map(a=>a.question_id)).size!==answers.length){await client.query('ROLLBACK');return res.status(400).json({error:'answers_must_cover_all_questions'});}
  const sub=await client.query(`INSERT INTO homework_submissions(homework_id,school_id,student_id,status,submitted_at) VALUES($1,$2,$3,'submitted',now()) ON CONFLICT(homework_id,student_id) DO UPDATE SET status='submitted',submitted_at=now(),score=NULL,feedback='',graded_by=NULL,graded_at=NULL WHERE homework_submissions.status<>'reviewed' RETURNING id`,[req.params.id,req.user.school_id,req.user.sub]);
  if(!sub.rowCount){await client.query('ROLLBACK');return res.status(409).json({error:'homework_already_reviewed'});}
  for(const a of answers)await client.query(`INSERT INTO homework_answers(submission_id,question_id,answer_text,updated_at) VALUES($1,$2,$3,now()) ON CONFLICT(submission_id,question_id) DO UPDATE SET answer_text=EXCLUDED.answer_text,updated_at=now()`,[sub.rows[0].id,a.question_id,a.answer_text]);
  await client.query('COMMIT');
  res.status(201).json({ok:true,submitted_at:new Date().toISOString()});
 }catch(e){await client.query('ROLLBACK');console.error(e);res.status(500).json({error:'homework_submit_failed'});}
 finally{client.release();}
});

app.use(express.static(new URL('../public',import.meta.url).pathname));app.get('*',(_req,res)=>res.sendFile(new URL('../public/index.html',import.meta.url).pathname));
const port=process.env.PORT||8000;init().then(()=>app.listen(port,'0.0.0.0',()=>console.log(`Listening on ${port}`))).catch(e=>{console.error(e);process.exit(1)});
