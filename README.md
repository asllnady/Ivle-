# منصة التعلّم الموحدة

منصة عربية RTL متعددة المدارس، مبنية على Node.js 22 وExpress وPostgreSQL، مع واجهة PWA وREST API محمية بـJWT.

## التشغيل

- `npm install`
- ضبط متغيرات البيئة المذكورة أدناه.
- `npm start`

## متغيرات البيئة

`DATABASE_URL`, `JWT_SECRET`, `LLM_API_KEY`, `MCP_SERVER_URL`, `MCP_API_KEY`, `INITIAL_ADMIN_ID`, `INITIAL_ADMIN_PIN`. ويمكن اختيارياً ضبط `LLM_BASE_URL` و`LLM_MODEL`.

## التوثيق والفحص

- Swagger UI: `/api/docs`
- OpenAPI JSON: `/api/openapi.json`
- Health: `/health`

## المسارات الأساسية

- `POST /api/auth/login` و`POST /api/auth/change-password`
- `GET /api/me`
- `POST /api/schools` (إنشاء مدرسة مع حساب مديرها الأول)
- `POST /api/users` و`POST /api/users/import-csv` و`POST /api/users/:id/reset-pin`
- `GET/POST /api/books` و`POST /api/books/:id/units` و`POST /api/books/:id/chunks`
- `POST /api/teacher/assignments` و`PUT /api/teacher/curriculum`
- `GET /api/teacher/questions` و`POST /api/teacher/questions/:id/reply`
- `POST /api/student/chat` و`POST /api/student/questions/:id/forward` و`GET /api/student/questions`

التسجيل الذاتي غير متاح. الرموز المؤقتة تُحفظ كتجزئات وتُعرض مرة واحدة فقط، ويُفرض تغييرها قبل استخدام بقية واجهات API. تتم تصفية بيانات المدارس على مستوى الاستعلامات. يوصى بإجراء اختبار اختراق ومراجعة صلاحيات شاملين قبل إطلاق الخدمة لطلاب حقيقيين.
اختبار صلاحية الكتابة على المستودع

## إسناد المقررات والسبورة الذكية

- إدارة المدرسة: `GET /api/admin/teachers`, `GET /api/admin/books`, `GET /api/admin/assignments`.
- إسناد مادة لمعلم عبر عدة صفوف وكتاب مستقل لكل صف: `POST /api/teacher/assignments` مع `{teacher_id, subject, grades:[{grade,book_id}]}`.
- إسنادات المعلم: `GET /api/teacher/assignments`.
- شروحات المعلم: `GET/POST /api/teacher/lessons`، و`GET/PUT /api/teacher/lessons/:id`.
- صفحات السبورة تحفظ عناصر الرسم في PostgreSQL بصيغة JSONB.
- ملاحظات الدرس: `POST /api/teacher/lessons/:id/notes`، وتدعم `private` و`published`.
- مساعد المعلم: `POST /api/teacher/assistant`، ويعتمد على نصوص الكتاب وخدمة الذكاء الاصطناعي المهيأة.
- شروحات الطالب المنشورة: `GET /api/student/lessons` و`GET /api/student/lessons/:id`.

عند بدء الخادم، تنفذ إضافات المخطط تلقائياً وتُنقل الإسنادات القديمة من `teacher_book_assignments` إلى جداول الإسناد الجديدة دون حذف السجلات القديمة.
