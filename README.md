# منصة التعلّم الموحدة

منصة تعليمية عربية متعددة المدارس، مبنية على Node.js 22 وExpress وPostgreSQL، مع واجهة عربية RTL وواجهات REST محمية بـJWT.

## التشغيل

1. تثبيت Node.js 22 أو أحدث.
2. تنفيذ `npm ci`.
3. ضبط متغيرات البيئة المطلوبة.
4. تنفيذ `npm start`.

## متغيرات البيئة

- `DATABASE_URL`: اتصال PostgreSQL.
- `JWT_SECRET`: مفتاح توقيع رموز الدخول.
- `INITIAL_ADMIN_ID` و`INITIAL_ADMIN_PIN`: اختياريان لإنشاء مدير النظام الأول عند التشغيل الأول.

لم تعد واجهات المساعد التعليمي بالذكاء الاصطناعي جزءاً من مسارات المنصة النشطة.

## الفحص والتوثيق

- `npm run check`: فحص صياغة ملفات JavaScript.
- `npm test`: اختبارات انحدار ثابتة للتحقق من وجود قيود الصلاحيات والعزل في تعريفات المسارات والاستعلامات.
- Swagger UI: `/api/docs`.
- OpenAPI JSON: `/api/openapi.json`.
- Health: `/health`.

اختبارات الانحدار الثابتة لا تحل محل اختبارات التكامل على PostgreSQL أو اختبارات E2E باستخدام حسابات فعلية من مدرستين وشعبتين مختلفتين.

## الوظائف والمسارات الرئيسية

### الحسابات والمدارس
- `POST /api/auth/login` و`POST /api/auth/change-password`.
- `GET /api/me`.
- `POST /api/schools` و`GET /api/schools` لإدارة النظام العامة.
- `POST /api/users` و`POST /api/users/import-csv` و`POST /api/users/:id/reset-pin`.

### المناهج والإسناد
- إدارة المدرسة: `GET /api/admin/teachers` و`GET /api/admin/books` و`GET /api/admin/assignments`.
- إسناد مقرر وصف وشعبة لمعلم: `POST /api/teacher/assignments`.
- عرض إسنادات المعلم: `GET /api/teacher/assignments`.
- إنشاء الوحدات يتم بواسطة المعلم من خلال `POST /api/teacher/assignments/:id/units` بعد التحقق من الإسناد النشط.
- مسارات إدارة المدرسة القديمة لإنشاء الوحدات أو تعديلها أو حذفها أزيلت.

### الدروس والتواصل والجدولة
- المعلم: `GET/POST /api/teacher/lessons` و`GET/PUT /api/teacher/lessons/:id`.
- الطالب: `GET /api/student/lessons` و`GET /api/student/lessons/:id`.
- رسائل الطالب للمعلم: `POST/GET /api/student/lessons/:id/messages`.
- صندوق محادثات المعلم: `GET /api/teacher/conversations` ومسارات الرسائل التابعة له.
- الجدولة: `POST /api/teacher/lessons/:id/schedule` وواجهتا جدول المعلم والطالب.

### الواجبات والتقييم
- إنشاء وعرض واجبات المعلم: `GET /api/teacher/homework` و`POST /api/teacher/lessons/:id/homework`.
- مراجعة التسليمات: `GET /api/teacher/homework/:id/submissions` و`POST /api/teacher/homework/submissions/:id/review`.
- الطالب: `GET /api/student/homework` و`GET /api/student/homework/:id` و`POST /api/student/homework/:id/submit`.
- لا يسمح مسار التسليم باستبدال واجب سبق للمعلم تصحيحه.

## البيانات والترحيلات

تُنفّذ إضافات المخطط عند بدء الخادم. صُممت التغييرات لتكون إضافية وتحافظ على البيانات السابقة؛ ومع ذلك يجب تجربة الترحيلات على نسخة احتياطية من قاعدة بيانات PostgreSQL قبل أي نشر فعلي.

- سجل الطالب الدراسي: `GET /api/student/academic-history` للطالب نفسه، و`GET /api/admin/students/:id/academic-history` لمدير مدرسته.
- يحتفظ كل تسجيل جديد باسم المرحلة وقت إنشائه. التسجيلات التاريخية القديمة التي لا تحتوي هذه المعلومة تُعرض دون تخمين المرحلة بأثر رجعي.

## تنبيه قبل الإطلاق

قبل استخدام المنصة مع طلاب حقيقيين، يجب إجراء اختبارات تكامل على PostgreSQL واختبارات E2E تغطي:
- الفصل بين المدارس وعدم قراءة أو تعديل بيانات مدرسة أخرى.
- الفصل بين الشعب حتى عند اشتراكها في الصف والمقرر.
- إيقاف الإسناد ثم التأكد من منع الوصول إلى الدروس والرسائل والواجبات المرتبطة به.
- صلاحيات المدير والمعلم والطالب، وإنشاء الواجب وتسليمه وتصحيحه.
- التحقق من الترحيلات على نسخة احتياطية وعدم فقد البيانات.
