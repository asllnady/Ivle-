// Interactive teacher classroom, whiteboard and student lesson viewer.
function boardDraw(canvas,elements=[]){
  if(!canvas)return;
  const rect=canvas.getBoundingClientRect(),w=Math.max(320,Math.floor(rect.width||900)),h=Math.max(300,Math.floor(rect.height||440)),dpr=Math.min(window.devicePixelRatio||1,2);
  if(canvas.width!==Math.floor(w*dpr)||canvas.height!==Math.floor(h*dpr)){canvas.width=Math.floor(w*dpr);canvas.height=Math.floor(h*dpr);}
  const ctx=canvas.getContext('2d');ctx.setTransform(dpr,0,0,dpr,0,0);ctx.clearRect(0,0,w,h);ctx.fillStyle='#fff';ctx.fillRect(0,0,w,h);
  for(const el of elements){if(!el)continue;ctx.save();ctx.strokeStyle=el.color||'#183b67';ctx.fillStyle=el.color||'#183b67';ctx.lineWidth=Math.max(1,(el.width||3)*w/900);ctx.lineCap='round';ctx.lineJoin='round';
    if(el.type==='stroke'||el.type==='erase'){ctx.globalCompositeOperation=el.type==='erase'?'destination-out':'source-over';const pts=el.points||[];if(pts.length){ctx.beginPath();ctx.moveTo(pts[0].x*w,pts[0].y*h);for(const p of pts.slice(1))ctx.lineTo(p.x*w,p.y*h);if(pts.length===1){ctx.lineTo(pts[0].x*w+.1,pts[0].y*h+.1)}ctx.stroke();}}
    else if(el.type==='line'){ctx.beginPath();ctx.moveTo(el.x*w,el.y*h);ctx.lineTo(el.x2*w,el.y2*h);ctx.stroke();}
    else if(el.type==='rect'){ctx.strokeRect(el.x*w,el.y*h,(el.x2-el.x)*w,(el.y2-el.y)*h);}
    else if(el.type==='circle'){const rx=Math.abs(el.x2-el.x)*w/2,ry=Math.abs(el.y2-el.y)*h/2;ctx.beginPath();ctx.ellipse((el.x+el.x2)*w/2,(el.y+el.y2)*h/2,Math.max(1,rx),Math.max(1,ry),0,0,Math.PI*2);ctx.stroke();}
    else if(el.type==='text'){ctx.font='bold '+Math.max(14,(el.fontSize||22)*w/900)+'px Tajawal, sans-serif';ctx.direction='rtl';ctx.textAlign='right';ctx.fillText(el.text||'',el.x*w,el.y*h);}
    ctx.restore();
  }
}
window.renderTeacherDashboard=async function(root){
 root.innerHTML='<h2>لوحة المعلم</h2><p class="muted">اختر المقرر والصف والشعبة المسندة إليك، ثم أنشئ الوحدة والدرس وانشرهما لطلاب هذا الإسناد فقط.</p>'+
 '<section class="panel"><h3>إسناداتي</h3><div id="teacherAssignments" class="list">جارٍ التحميل...</div></section>'+
 '<section class="panel"><h3>إنشاء وحدة تعليمية</h3><form id="newUnit" class="grid"><label>الإسناد والصف والشعبة<select name="assignment_key" id="unitAssignment" required></select></label><label>رقم الوحدة<input name="unit_number" type="number" min="1" required></label><label>عنوان الوحدة<input name="title" maxlength="180" required></label><button>حفظ الوحدة</button></form><p class="muted">تُضاف الوحدة إلى مقرر الإسناد المحدد، ويمكن للمعلم إنشاء وحدات متعددة.</p></section>'+
 '<section class="panel"><h3>إنشاء درس جديد</h3><form id="newLesson" class="grid"><label>الإسناد والصف والشعبة<select name="assignment_key" id="lessonAssignment" required></select></label><label>الوحدة<select name="unit_id" id="lessonUnit"><option value="">اختر الوحدة (اختياري)</option></select></label><label>عنوان الدرس<input name="lesson_title" required maxlength="240" placeholder="مثال: جمع الكسور"></label><button>إنشاء الدرس وفتح المحرر</button></form></section>'+
 '<section class="panel"><div class="row" style="justify-content:space-between"><h3>دروسي</h3><button type="button" id="refreshLessons" class="secondary">تحديث</button></div><div id="teacherLessons" class="list">جارٍ التحميل...</div></section>'+
 '<section class="panel" id="lessonEditor" hidden><div class="row" style="justify-content:space-between"><h3>محرر شرح الدرس</h3><button type="button" id="closeEditor" class="secondary">إغلاق</button></div><label>عنوان الشرح<input id="lessonTitle" maxlength="240"></label><label>اسم الدرس<input id="lessonName" maxlength="240"></label><div class="editor-toolbar"><button type="button" data-insert="# ">عنوان</button><button type="button" data-insert="**نص غامق**">غامق</button><button type="button" data-insert="- ">قائمة</button><button type="button" id="insertImage">إدراج صورة برابط</button></div><label>محتوى الشرح<textarea id="lessonContent" rows="16" placeholder="اكتب شرح الدرس هنا. يمكنك استخدام العناوين والقوائم والتنسيق وإدراج صورة برابط آمن."></textarea></label><div class="grid"><section><h4>ملاحظات المعلم</h4><form id="noteForm"><label>الملاحظة<textarea name="content" rows="3" required></textarea></label><label>الظهور<select name="visibility"><option value="private">خاصة بالمعلم</option><option value="published">منشورة للطلاب</option></select></label><button>إضافة ملاحظة</button></form><div id="lessonNotes" class="list"></div></section><section><h4>النشر</h4><label>حالة الدرس<select id="lessonStatus"><option value="draft">مسودة</option><option value="published">منشور للطلاب</option></select></label><p class="muted">لن يظهر الدرس إلا لطلاب الصف والشعبة المرتبطين بهذا الإسناد.</p><button type="button" id="saveLesson">حفظ الشرح</button><p id="saveStatus" class="muted" aria-live="polite"></p></section></div></section>'+
 '<section class="panel"><h3>أسئلة الطلاب</h3><div id="questions" class="list">جارٍ التحميل...</div></section>';
 const assignments=await api('/api/teacher/assignments');
 const key=function(a){return a.assignment_id+'|'+a.book_id+'|'+a.grade+'|'+(a.section||'');};
 const opts=assignments.map(function(a){return '<option value="'+esc(key(a))+'">'+esc(a.subject)+' — '+esc(a.grade)+(a.section?' · شعبة '+esc(a.section):'')+' — '+esc(a.book_title)+'</option>';}).join('');
 $('#unitAssignment').innerHTML=opts;$('#lessonAssignment').innerHTML=opts;
 $('#teacherAssignments').innerHTML=assignments.map(function(a){return '<div class="item"><b>'+esc(a.subject)+' — '+esc(a.book_title)+'</b><p>'+esc(a.grade)+(a.section?' · شعبة '+esc(a.section):'')+'</p></div>';}).join('')||'<p class="muted">لم تسند إليك مقررات بعد. راجع إدارة المدرسة.</p>';
 async function loadUnits(){const v=$('#lessonAssignment').value;if(!v){$('#lessonUnit').innerHTML='<option value="">اختر الوحدة (اختياري)</option>';return;}const parts=v.split('|');const us=await api('/api/books/'+parts[1]+'/units');$('#lessonUnit').innerHTML='<option value="">اختر الوحدة (اختياري)</option>'+us.map(function(u){return '<option value="'+esc(u.id)+'">'+esc(u.unit_number)+' — '+esc(u.title)+'</option>';}).join('');}
 $('#lessonAssignment').onchange=function(){loadUnits().catch(showError);};
 if(assignments.length)await loadUnits();
 $('#newUnit').onsubmit=async function(e){e.preventDefault();try{const d=Object.fromEntries(new FormData(e.target));const p=d.assignment_key.split('|');await api('/api/teacher/assignments/'+p[0]+'/units',{method:'POST',body:JSON.stringify({grade:p[2],section:p[3]||null,unit_number:Number(d.unit_number),title:d.title})});e.target.reset();await loadUnits();alert('تم حفظ الوحدة');}catch(x){showError(x);}};
 let current=null;
 function renderNotes(notes){$('#lessonNotes').innerHTML=(notes||[]).map(function(n){return '<div class="item"><span class="badge">'+(n.visibility==='published'?'منشورة':'خاصة')+'</span><p>'+esc(n.content)+'</p><button type="button" class="danger noteDelete" data-id="'+esc(n.id)+'">حذف</button></div>';}).join('')||'<p class="muted">لا توجد ملاحظات بعد.</p>';$('#lessonNotes').querySelectorAll('.noteDelete').forEach(function(b){b.onclick=async function(){try{await api('/api/teacher/lessons/'+current.id+'/notes/'+b.dataset.id,{method:'DELETE'});await openLesson(current.id);}catch(x){showError(x);}};});}
 async function openLesson(id){const s=await api('/api/teacher/lessons/'+id);current=s;$('#lessonTitle').value=s.title||'شرح الدرس';$('#lessonName').value=s.lesson_title||'';$('#lessonContent').value=s.lesson_content||'';$('#lessonStatus').value=s.status;renderNotes(s.notes);$('#saveStatus').textContent='';$('#lessonEditor').hidden=false;$('#lessonEditor').scrollIntoView({behavior:'smooth',block:'start'});}
 async function refreshLessons(){const ls=await api('/api/teacher/lessons');$('#teacherLessons').innerHTML=ls.map(function(s){return '<div class="item row" style="justify-content:space-between"><div><b>'+esc(s.lesson_title)+'</b><p>'+esc(s.title)+' · '+esc(s.grade)+' · '+esc(s.book_title)+' · '+(s.status==='published'?'منشور':'مسودة')+'</p></div><button type="button" data-open="'+esc(s.id)+'">فتح المحرر</button></div>';}).join('')||'<p class="muted">لم تنشئ دروساً بعد.</p>';$('#teacherLessons').querySelectorAll('[data-open]').forEach(function(b){b.onclick=function(){openLesson(b.dataset.open).catch(showError);};});}
 $('#newLesson').onsubmit=async function(e){e.preventDefault();try{const d=Object.fromEntries(new FormData(e.target));const p=d.assignment_key.split('|');const s=await api('/api/teacher/lessons',{method:'POST',body:JSON.stringify({book_id:p[1],grade:p[2],section:p[3]||null,unit_id:d.unit_id||null,title:'شرح الدرس',lesson_title:d.lesson_title})});await refreshLessons();await openLesson(s.id);}catch(x){showError(x);}};
 $('#refreshLessons').onclick=function(){refreshLessons().catch(showError);};$('#closeEditor').onclick=function(){$('#lessonEditor').hidden=true;current=null;};
 document.querySelectorAll('.editor-toolbar [data-insert]').forEach(function(b){b.onclick=function(){const t=$('#lessonContent'),a=t.selectionStart,z=t.selectionEnd,insert=b.dataset.insert;t.setRangeText(insert,t.selectionStart,t.selectionEnd,'end');t.focus();};});
 $('#insertImage').onclick=function(){const url=prompt('أدخل رابط صورة يبدأ بـ https://');if(url&&/^https:\/\/\S+$/i.test(url))$('#lessonContent').setRangeText('\n![صورة توضيحية]('+url+')\n',$('#lessonContent').selectionStart,$('#lessonContent').selectionEnd,'end');else if(url)alert('يجب أن يبدأ رابط الصورة بـ https://');};
 $('#saveLesson').onclick=async function(){if(!current)return;try{$('#saveStatus').textContent='جارٍ الحفظ...';const status=$('#lessonStatus').value;await api('/api/teacher/lessons/'+current.id,{method:'PUT',body:JSON.stringify({title:$('#lessonTitle').value,lesson_title:$('#lessonName').value,status,content:$('#lessonContent').value})});$('#saveStatus').textContent=status==='published'?'تم حفظ الدرس ونشره للشعبة المحددة.':'تم حفظ الدرس كمسودة.';await refreshLessons();}catch(x){$('#saveStatus').textContent=x.message;showError(x);}};
 $('#noteForm').onsubmit=async function(e){e.preventDefault();if(!current)return;try{const d=Object.fromEntries(new FormData(e.target));await api('/api/teacher/lessons/'+current.id+'/notes',{method:'POST',body:JSON.stringify(d)});e.target.reset();await openLesson(current.id);}catch(x){showError(x);}};
 const qs=await api('/api/teacher/questions');$('#questions').innerHTML=qs.map(function(q){return '<div class="item"><b>'+esc(q.student_name)+'</b><p>'+esc(q.question_text)+'</p><form data-id="'+esc(q.id)+'"><textarea name="teacher_reply" required placeholder="اكتب ردك"></textarea><button>إرسال الرد</button></form></div>';}).join('')||'لا توجد أسئلة';$('#questions').querySelectorAll('form').forEach(function(f){f.onsubmit=async function(e){e.preventDefault();try{await api('/api/teacher/questions/'+f.dataset.id+'/reply',{method:'POST',body:JSON.stringify({teacher_reply:new FormData(f).get('teacher_reply')})});await renderTeacherDashboard(root);}catch(x){showError(x);}};});
 await refreshLessons();
};
window.renderAdminAssignments=async function(){
 const teachers=await api('/api/admin/teachers'),books=await api('/api/admin/books');
 const subjectSelect=$('#assignSubject');$('#assignTeacher').innerHTML=teachers.map(t=>`<option value="${t.id}">${esc(t.full_name)}</option>`).join('');
 const subjects=[...new Set(books.map(b=>b.subject))].sort();subjectSelect.innerHTML=subjects.map(s=>`<option value="${esc(s)}">${esc(s)}</option>`).join('');
 function gradeRows(){const subject=subjectSelect.value,filtered=books.filter(b=>b.subject===subject),grades=[...new Set(filtered.map(b=>b.grade))].sort();$('#gradeBookRows').innerHTML=grades.map(g=>`<div class="grade-book-row"><label><input type="checkbox" data-grade-check="${esc(g)}"> ${esc(g)}</label><select data-grade-book="${esc(g)}">${filtered.filter(b=>b.grade===g).map(book=>`<option value="${book.id}">${esc(book.title)}</option>`).join('')}</select><input data-grade-section="${esc(g)}" aria-label="الشعبة للصف ${esc(g)}" placeholder="الشعبة (مثلاً أ)"></div>`).join('')||'<p class="muted">لا توجد كتب لهذه المادة.</p>';}
 subjectSelect.onchange=gradeRows;gradeRows();
 async function refresh(){const rows=await api('/api/admin/assignments');const groups=new Map();for(const r of rows){if(!groups.has(r.id))groups.set(r.id,{...r,grades:[]});if(r.grade_link_id)groups.get(r.id).grades.push(r);}
 $('#assignmentList').innerHTML=[...groups.values()].map(g=>`<div class="item"><b>${esc(g.teacher_name)} — ${esc(g.subject)}</b>${g.grades.map(x=>`<div class="row assignment-grade"><span>${esc(x.grade)}${x.section?' · شعبة '+esc(x.section):''} · ${esc(x.book_title||'')}</span><button type="button" class="danger removeGrade" data-id="${g.id}" data-link="${x.grade_link_id}">إلغاء إسناد الصف</button></div>`).join('')||'<p class="muted">لا توجد صفوف فعالة</p>'}</div>`).join('')||'<p class="muted">لم يتم إسناد مقررات بعد.</p>';
 $('#assignmentList').querySelectorAll('.removeGrade').forEach(b=>b.onclick=async()=>{if(!confirm('إيقاف إسناد هذا الصف؟'))return;try{await api('/api/teacher/assignments/'+b.dataset.id+'/grades/'+b.dataset.link,{method:'DELETE'});await refresh()}catch(x){showError(x)}});}
 $('#assignmentForm').onsubmit=async e=>{e.preventDefault();try{const grades=[...$('#gradeBookRows').querySelectorAll('[data-grade-check]:checked')].map(ch=>({grade:ch.dataset.gradeCheck,book_id:$('#gradeBookRows').querySelector('[data-grade-book="'+CSS.escape(ch.dataset.gradeCheck)+'"]').value,section:$('#gradeBookRows').querySelector('[data-grade-section="'+CSS.escape(ch.dataset.gradeCheck)+'"]').value.trim()||null}));if(!grades.length)throw Error('حدد صفاً واحداً على الأقل');await api('/api/teacher/assignments',{method:'POST',body:JSON.stringify({teacher_id:$('#assignTeacher').value,subject:subjectSelect.value,grades})});alert('تم إسناد المقرر للمعلم');await refresh();}catch(x){showError(x)}};
 await refresh();
};
function lessonContentHtml(value){
 const escText=function(s){return String(s??'').replace(/[&<>"']/g,function(ch){return {'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch];});};
 return String(value||'').split(/\r?\n/).map(function(line){
  const image=line.match(/^!\[([^\]]*)\]\((https:\/\/[^\s)]+)\)$/i);
  if(image)return '<p><img class="lesson-image" src="'+escText(image[2])+'" alt="'+escText(image[1])+'" loading="lazy"></p>';
  if(/^###\s+/.test(line))return '<h4>'+escText(line.replace(/^###\s+/,''))+'</h4>';
  if(/^##\s+/.test(line))return '<h3>'+escText(line.replace(/^##\s+/,''))+'</h3>';
  if(/^#\s+/.test(line))return '<h2>'+escText(line.replace(/^#\s+/,''))+'</h2>';
  if(/^\s*-\s+/.test(line))return '<li>'+escText(line.replace(/^\s*-\s+/,''))+'</li>';
  if(!line.trim())return '<div class="lesson-spacer"></div>';
  return '<p>'+escText(line).replace(/\*\*(.+?)\*\*/g,'<strong>$1</strong>')+'</p>';
 }).join('');
}
window.renderStudentLessons=async function(){
 const box=$('#studentLessons');if(!box)return;try{
  const lessons=await api('/api/student/lessons');
  box.innerHTML=lessons.map(function(s){return '<div class="item"><b>'+esc(s.lesson_title)+'</b><p>'+esc(s.book_title)+' · '+esc(s.grade)+' · '+esc(s.unit_title||'')+'</p><button type="button" data-student-lesson="'+esc(s.id)+'">مشاهدة شرح المعلم</button></div>';}).join('')||'<p class="muted">لا توجد شروحات منشورة لمقرراتك حالياً.</p>';
  box.querySelectorAll('[data-student-lesson]').forEach(function(b){b.onclick=async function(){try{
   const s=await api('/api/student/lessons/'+b.dataset.studentLesson);let viewer=$('#studentLessonViewer');
   if(!viewer){viewer=document.createElement('section');viewer.id='studentLessonViewer';viewer.className='panel';box.after(viewer);}
   const content=s.lesson_content?'<article class="lesson-content">'+lessonContentHtml(s.lesson_content)+'</article>':(s.pages||[]).map(function(p){return '<div class="student-board-page"><canvas class="studentCanvas" data-elements="'+esc(JSON.stringify(p.elements))+'"></canvas><small>صفحة '+p.page_number+'</small></div>';}).join('');
   viewer.innerHTML='<h3>'+esc(s.lesson_title)+'</h3><p class="muted">'+esc(s.book_title)+' · '+esc(s.grade)+'</p>'+content+(s.notes||[]).map(function(n){return '<div class="notice"><b>ملاحظة المعلم</b><p>'+esc(n.content)+'</p></div>';}).join('');
   viewer.querySelectorAll('canvas').forEach(function(canvas){try{boardDraw(canvas,JSON.parse(canvas.dataset.elements));}catch{}});
   viewer.scrollIntoView({behavior:'smooth',block:'start'});
  }catch(x){showError(x);}};});
 }catch(e){box.textContent=e.message||'تعذر تحميل الشروحات';}
};
