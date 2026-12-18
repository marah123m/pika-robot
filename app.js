// =========================================================
// استدعاء المكتبات الأساسية لتشغيل السيرفر وقاعدة البيانات
// =========================================================
const express = require('express'); // مكتبة Express لبناء السيرفر واستقبال الطلبات (GET / POST / DELETE)
const cors = require('cors'); // مكتبة CORS للسماح بالاتصال من المتصفح أو أجهزة خارجية
const { MongoClient } = require('mongodb'); // عميل MongoDB الرسمي للاتصال بقاعدة البيانات السحابية (Atlas)

const app = express(); // إنشاء تطبيق السيرفر
const PORT = process.env.PORT || 3000; // رقم المنفذ: يأخذه من Render تلقائياً أو 3000 عند التشغيل المحلي

const MONGO_URI = process.env.MONGO_URI; // رابط الاتصال بـ MongoDB Atlas (محفوظ في Environment داخل Render)
const DB_NAME = 'pika_robot_db'; // اسم قاعدة البيانات داخل MongoDB Atlas

// رابط سكربت غوغل المسؤول عن إرسال إيميل كود التحقق
const GOOGLE_SCRIPT_URL = 'https://script.google.com/macros/s/AKfycbz8IASoWALg7oTee6WM4TG6D5oWoR-PGRtoiAiUFdv97xKO3yVJHfr_Yr3L2gG56F8v/exec';

const verificationCodes = {}; // تخزين مؤقت بالذاكرة لكود التحقق مقابل كل إيميل

// =========================================================
// إعدادات السيرفر الوسطية (Middleware)
// =========================================================
app.use(cors()); // تفعيل CORS لجميع الطلبات
app.use(express.json({ limit: '10mb' })); // السماح بقراءة بيانات JSON المرسلة في body الطلب
app.use(express.static(__dirname)); // عرض ملفات الواجهة (مثل index.html) من نفس مجلد المشروع

// متغيرات لحفظ الاتصال بقاعدة البيانات والجداول (Collections)
let db = null; // كائن قاعدة البيانات الرئيسي
let usersCol = null; // جدول المستخدمين والحسابات
let membersCol = null; // جدول أفراد العائلة
let logsCol = null; // جدول السجلات والتفاعلات اليومية داخل مجلد كل فرد
let sensorHistoryCol = null; // جدول سجل الحساسات اليومي والتقييم العام للمنزل

// =========================================================
// دالة الاتصال بـ MongoDB Atlas عند بدء تشغيل السيرفر
// =========================================================
async function initDatabase() {
  if (!MONGO_URI) {
    // إيقاف التشغيل وإظهار رسالة واضحة إذا لم يُضف متغير MONGO_URI في Render
    throw new Error('MONGO_URI environment variable is missing!');
  }

  const client = new MongoClient(MONGO_URI); // إنشاء عميل MongoDB باستخدام الرابط
  await client.connect(); // تنفيذ الاتصال بالسحابة وانتظار نجاحه

  db = client.db(DB_NAME); // تحديد قاعدة البيانات المطلوبة
  usersCol = db.collection('users'); // ربط جدول المستخدمين
  membersCol = db.collection('family_members'); // ربط جدول أفراد العائلة
  logsCol = db.collection('member_logs'); // ربط جدول تقارير الفرد اليومية
  sensorHistoryCol = db.collection('sensor_history'); // ربط جدول سجل الحساسات اليومي للمنزل

  console.log('Connected to MongoDB Atlas successfully!'); // رسالة تأكيد في Logs
}

// =========================================================
// 1. إرسال كود التحقق عبر الإيميل (للتسجيل أو نسيان كلمة السر)
// =========================================================
app.post('/api/send-code', async function(req, res) {
  const email = (req.body.email || '').trim().toLowerCase(); // تنظيف الإيميل وتوحيد الأحرف لصغيرة
  const code = Math.floor(1000 + Math.random() * 9000).toString(); // توليد كود عشوائي من 4 أرقام
  verificationCodes[email] = code; // حفظ الكود مؤقتاً مقابل هذا الإيميل

  try {
    // بناء رابط طلب سكربت غوغل مع تمرير الإيميل والكود
    const url = GOOGLE_SCRIPT_URL + '?email=' + encodeURIComponent(email) + '&code=' + encodeURIComponent(code);
    const response = await fetch(url, { method: 'GET', redirect: 'follow' }); // إرسال الطلب
    const text = await response.text(); // قراءة الرد كنص
    console.log('Google Script Status:', response.status, 'Body:', text);

    // التأكد إن الرد ناجح وليس صفحة خطأ HTML
    if (!response.ok || text.includes('<!DOCTYPE html>') || text.includes('Exception')) {
      return res.status(500).json({
        success: false,
        message: 'Google Error (' + response.status + '): ' + text.substring(0, 120)
      });
    }

    res.json({ success: true }); // إبلاغ الواجهة بنجاح الإرسال
  } catch (err) {
    console.error('Email Error:', err);
    res.status(500).json({ success: false, message: 'Server Error: ' + err.message });
  }
});

// =========================================================
// 2. إنشاء حساب جديد
// =========================================================
app.post('/api/register', async function(req, res) {
  const b = req.body;
  const email = (b.email || '').trim().toLowerCase();

  // التحقق من تطابق كود التفعيل المرسل للإيميل
  if (verificationCodes[email] !== b.code) {
    return res.status(400).json({ success: false, message: 'Wrong verification code!' });
  }

  try {
    // التأكد أن الإيميل أو السيريال غير مستخدمين مسبقاً
    const existing = await usersCol.findOne({
      $or: [{ email: email }, { serial_id: b.serial_id }]
    });

    if (existing) {
      return res.status(400).json({ success: false, message: 'Email or Serial already exists!' });
    }

    // إدخال بيانات الحساب الجديد في MongoDB Atlas
    await usersCol.insertOne({
      serial_id: b.serial_id, // الرقم التسلسلي الفريد للروبوت
      username: b.username, // اسم ولي الأمر
      email: email, // الإيميل
      password: b.password, // كلمة السر
      robot_name: 'Pika', // الاسم الافتراضي للروبوت
      default_persona: 'Cute & Gentle 🥰', // الشخصية الافتراضية
      retention_days: 365 // مدة الاحتفاظ بسجل الحساسات الافتراضية (سنة كاملة)
    });

    delete verificationCodes[email]; // حذف الكود المؤقت بعد استخدامه
    res.json({ success: true, serial_id: b.serial_id });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Error creating account: ' + err.message });
  }
});

// =========================================================
// 3. تسجيل الدخول
// =========================================================
app.post('/api/login', async function(req, res) {
  const b = req.body;
  const email = (b.email || '').trim().toLowerCase();

  try {
    // البحث عن مستخدم بنفس الإيميل وكلمة السر (مع استثناء حقل _id الداخلي من الرد)
    const user = await usersCol.findOne(
      { email: email, password: b.password },
      { projection: { _id: 0 } }
    );

    if (user) {
      res.json({ success: true, user: user }); // نجاح الدخول وإرجاع بيانات المستخدم
    } else {
      res.status(401).json({ success: false, message: 'Invalid email or password!' });
    }
  } catch (err) {
    res.status(500).json({ success: false, message: 'Login error: ' + err.message });
  }
});

// =========================================================
// 4. إعادة تعيين كلمة السر (باستخدام كود الإيميل)
// =========================================================
app.post('/api/reset-password', async function(req, res) {
  const b = req.body;
  const email = (b.email || '').trim().toLowerCase();

  if (verificationCodes[email] !== b.code) {
    return res.status(400).json({ success: false, message: 'Wrong verification code!' });
  }

  try {
    // تحديث كلمة السر في حساب المستخدم المطابق للإيميل
    const result = await usersCol.updateOne(
      { email: email },
      { $set: { password: b.new_password } }
    );

    if (result.matchedCount === 0) {
      return res.status(404).json({ success: false, message: 'Email not found!' });
    }

    delete verificationCodes[email]; // حذف الكود المؤقت بعد نجاح التغيير
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Error resetting password!' });
  }
});

// =========================================================
// 5. تحديث اسم الروبوت والشخصية الافتراضية
// =========================================================
app.post('/api/robot-config', async function(req, res) {
  const b = req.body;
  try {
    await usersCol.updateOne(
      { serial_id: b.serial_id },
      { $set: { robot_name: b.robot_name, default_persona: b.default_persona } }
    );
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false });
  }
});

// =========================================================
// 6. إضافة فرد عائلة جديد
// =========================================================
app.post('/api/members', async function(req, res) {
  const b = req.body;
  const newId = Date.now(); // توليد رقم تعريفي عددي فريد للفرد باستخدام التوقيت الحالي

  try {
    await membersCol.insertOne({
      id: newId,
      serial_id: b.serial_id,
      name: b.name,
      gender: b.gender || 'Member',
      age: b.age,
      religion: b.religion,
      persona: b.persona,
      health: b.health,
      behavior: b.behavior,
      voice_status: b.voice_status,
      avatar: b.avatar
    });

    res.json({ success: true, id: newId });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// =========================================================
// 7. جلب بيانات الروبوت وقائمة أفراد العائلة
// =========================================================
app.get('/api/robot-data/:serial_id', async function(req, res) {
  const serial_id = req.params.serial_id;

  try {
    // جلب بيانات الروبوت بدون إرجاع كلمة السر
    const user = await usersCol.findOne(
      { serial_id: serial_id },
      { projection: { _id: 0, password: 0 } }
    );

    if (!user) {
      return res.status(404).json({ success: false, message: 'Robot Serial not found' });
    }

    // جلب جميع أفراد العائلة المرتبطين بهذا السيريال
    const members = await membersCol
      .find({ serial_id: serial_id }, { projection: { _id: 0 } })
      .toArray();

    res.json({
      success: true,
      robot: user,
      family_members: members
    });
  } catch (err) {
    res.status(500).json({ success: false, message: err.message });
  }
});

// =========================================================
// 8. حذف فرد عائلة وكل سجلاته اليومية
// =========================================================
app.delete('/api/members/:id', async function(req, res) {
  const memberId = parseInt(req.params.id, 10); // تحويل الرقم من نص إلى عدد صحيح
  try {
    await logsCol.deleteMany({ member_id: memberId }); // حذف تقارير الفرد أولاً
    await membersCol.deleteOne({ id: memberId }); // ثم حذف الفرد نفسه
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false });
  }
});

// =========================================================
// 9. جلب السجلات اليومية الخاصة بفرد معين (داخل مجلده)
// =========================================================
app.get('/api/members/:id/logs', async function(req, res) {
  const memberId = parseInt(req.params.id, 10);
  try {
    const logs = await logsCol
      .find({ member_id: memberId }, { projection: { _id: 0 } })
      .sort({ id: -1 }) // ترتيب التقارير من الأحدث إلى الأقدم
      .toArray();

    res.json({ success: true, logs: logs });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// =========================================================
// 10. إضافة سجل تفاعل يومي جديد داخل مجلد الفرد
// =========================================================
app.post('/api/members/:id/logs', async function(req, res) {
  const memberId = parseInt(req.params.id, 10);
  const b = req.body;
  const newLogId = Date.now(); // رقم فريد للسجل
  // تنسيق التاريخ والوقت الحاليين: YYYY-MM-DD HH:MM
  const nowStr = b.log_date || new Date().toISOString().slice(0, 16).replace('T', ' ');

  try {
    await logsCol.insertOne({
      id: newLogId,
      member_id: memberId,
      serial_id: b.serial_id || '',
      log_date: nowStr,
      conversations: b.conversations || 'No conversation summary provided.',
      robot_notes: b.robot_notes || 'No specific notes.',
      behavior_category: b.behavior_category || 'Neutral',
      analytics: b.analytics || 'Pending AI analysis.',
      recommendations: b.recommendations || 'No recommendations yet.'
    });

    res.json({ success: true, id: newLogId, log_date: nowStr });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// =========================================================
// 11. حذف سجل يومي معين من مجلد الفرد
// =========================================================
app.delete('/api/logs/:logId', async function(req, res) {
  const logId = parseInt(req.params.logId, 10);
  try {
    await logsCol.deleteOne({ id: logId });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false });
  }
});

// =========================================================
// 12. حفظ أو تحديث سجل الحساسات وتقييم المنزل لليوم الحالي
// =========================================================
app.post('/api/sensors/log', async function(req, res) {
  const b = req.body;
  const serial_id = b.serial_id;
  if (!serial_id) {
    return res.status(400).json({ success: false, message: 'Missing serial_id' });
  }

  const today = new Date().toISOString().slice(0, 10); // تاريخ اليوم بصيغة YYYY-MM-DD
  const nowTime = new Date().toISOString().slice(11, 16); // وقت آخر تحديث بصيغة HH:MM

  // حساب التقييم العام لحالة المنزل حسب حدود الحساسات
  const homeStatus = (b.gas > 2000 || b.temp >= 45 || b.temp < 20 || b.hum > 75)
    ? 'Danger' // خطر
    : (b.gas > 1500 || b.temp >= 38 || b.hum > 65)
      ? 'Warning' // تحذير
      : 'Safe'; // آمن

  try {
    // upsert: true يعني:
    // - إذا يوجد سجل لليوم -> يحدّثه بأحدث القراءات
    // - إذا لا يوجد سجل لليوم -> ينشئ سجلاً جديداً لليوم
    // (هكذا نضمن سجل واحد لكل يوم، خفيف ومنظّم حتى لسنة كاملة)
    await sensorHistoryCol.updateOne(
      { serial_id: serial_id, date: today },
      {
        $set: {
          serial_id: serial_id,
          date: today,
          last_updated: nowTime,
          temp: b.temp,
          hum: b.hum,
          gas: b.gas,
          dist: b.dist,
          mood: b.mood || 'normal',
          home_status: homeStatus
        }
      },
      { upsert: true }
    );

    // جلب مدة الاحتفاظ المختارة بحساب المستخدم (الافتراضي 365 يوم)
    const user = await usersCol.findOne(
      { serial_id: serial_id },
      { projection: { retention_days: 1 } }
    );
    const retentionDays = (user && user.retention_days) ? parseInt(user.retention_days, 10) : 365;

    // حساب أقدم تاريخ مسموح بالاحتفاظ به وحذف ما هو أقدم منه تلقائياً
    const cutoff = new Date(Date.now() - retentionDays * 86400000).toISOString().slice(0, 10);
    await sensorHistoryCol.deleteMany({ serial_id: serial_id, date: { $lt: cutoff } });

    res.json({ success: true, date: today, home_status: homeStatus });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// =========================================================
// 13. جلب سجل الحساسات اليومي وتقييم المنزل لعرضه بالجدول
// =========================================================
app.get('/api/sensors/history/:serial_id', async function(req, res) {
  const serial_id = req.params.serial_id;
  try {
    // قراءة مدة الاحتفاظ المحفوظة في حساب المستخدم
    const user = await usersCol.findOne(
      { serial_id: serial_id },
      { projection: { retention_days: 1 } }
    );
    const retentionDays = (user && user.retention_days) ? parseInt(user.retention_days, 10) : 365;

    // تحديد عدد الأيام المطلوب عرضها
    const days = parseInt(req.query.days, 10) || retentionDays;
    const cutoff = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);

    // جلب السجلات من تاريخ cutoff فما فوق ($gte)، مرتبة من الأحدث للأقدم
    const history = await sensorHistoryCol
      .find({ serial_id: serial_id, date: { $gte: cutoff } }, { projection: { _id: 0 } })
      .sort({ date: -1 })
      .toArray();

    res.json({ success: true, retention_days: retentionDays, history: history });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// =========================================================
// 14. تحديث مدة الاحتفاظ بالسجلات (30 / 90 / 180 / 365 يوم)
// =========================================================
app.post('/api/retention', async function(req, res) {
  const { serial_id, retention_days } = req.body;
  // حصر المدة بين 7 أيام و 10 سنوات كحد أقصى للأمان
  const days = Math.max(7, Math.min(3650, parseInt(retention_days, 10) || 365));

  try {
    // تحديث الخيار في حساب المستخدم
    await usersCol.updateOne({ serial_id: serial_id }, { $set: { retention_days: days } });

    // حذف السجلات الأقدم من المدة الجديدة فوراً
    const cutoff = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
    await sensorHistoryCol.deleteMany({ serial_id: serial_id, date: { $lt: cutoff } });

    res.json({ success: true, retention_days: days });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// =========================================================
// تشغيل قاعدة البيانات أولاً ثم تشغيل السيرفر
// =========================================================
initDatabase()
  .then(function() {
    app.listen(PORT, function() {
      console.log('Server is running on port ' + PORT);
    });
  })
  .catch(function(err) {
    console.error('Failed to connect to MongoDB Atlas:', err);
    process.exit(1); // إيقاف السيرفر مع إظهار الخطأ في Logs
  });