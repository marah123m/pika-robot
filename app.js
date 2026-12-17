const express = require('express'); // استدعاء مكتبة Express لبناء السيرفر
const cors = require('cors'); // استدعاء مكتبة CORS للسماح بالاتصال من المتصفح والأجهزة
const { MongoClient } = require('mongodb'); // استدعاء عميل MongoDB الرسمي للاتصال بالسحابة

const app = express(); // إنشاء تطبيق السيرفر
const PORT = process.env.PORT || 3000; // رقم المنفذ (من Render أو 3000 محلياً)

const MONGO_URI = process.env.MONGO_URI; // قراءة رابط MongoDB Atlas من إعدادات Environment في Render
const DB_NAME = 'pika_robot_db'; // اسم قاعدة البيانات داخل MongoDB Atlas

const GOOGLE_SCRIPT_URL = 'https://script.google.com/macros/s/AKfycbz8IASoWALg7oTee6WM4TG6D5oWoR-PGRtoiAiUFdv97xKO3yVJHfr_Yr3L2gG56F8v/exec'; // رابط سكربت غوغل لإرسال كود التحقق

app.use(cors()); // تفعيل CORS
app.use(express.json({ limit: '10mb' })); // قراءة بيانات JSON القادمة للطلبات
app.use(express.static(__dirname)); // عرض ملفات الموقع مثل index.html من نفس المجلد

let db = null; // متغير لحفظ الاتصال بقاعدة البيانات
let usersCol = null; // جدول (Collection) المستخدمين والحسابات
let membersCol = null; // جدول أفراد العائلة
let logsCol = null; // جدول السجلات والتقارير اليومية للـ AI
let codesCol = null; // جدول أكواد التحقق الدائم في MongoDB Atlas

async function initDatabase() { // دالة الاتصال بـ MongoDB Atlas عند تشغيل السيرفر
  if (!MONGO_URI) { // التأكد إن رابط MONGO_URI مضاف في Render
    throw new Error('MONGO_URI environment variable is missing!');
  }

  const client = new MongoClient(MONGO_URI); // إنشاء عميل الاتصال باستخدام الرابط
  await client.connect(); // تنفيذ الاتصال بالسحابة وانتظار نجاحه

  db = client.db(DB_NAME); // اختيار قاعدة البيانات
  usersCol = db.collection('users'); // ربط جدول المستخدمين
  membersCol = db.collection('family_members'); // ربط جدول أفراد العائلة
  logsCol = db.collection('member_logs'); // ربط جدول السجلات اليومية
  codesCol = db.collection('verification_codes'); // ربط جدول أكواد التحقق

  console.log('Connected to MongoDB Atlas successfully!'); // رسالة تأكيد في Logs
}

// =========================================================
// غرفة 1: إرسال كود التحقق عبر الإيميل وحفظه بـ MongoDB Atlas
// =========================================================
app.post('/api/send-code', async function(req, res) {
  const email = (req.body.email || '').trim().toLowerCase(); // تنظيف الإيميل وتوحيد الأحرف لصغيرة
  const code = Math.floor(1000 + Math.random() * 9000).toString(); // توليد كود من 4 أرقام كنص

  try {
    await codesCol.updateOne( // حفظ أو تحديث آخر كود لهذا الإيميل في السحابة
      { email: email },
      { $set: { code: code, createdAt: new Date() } },
      { upsert: true }
    );
    console.log('CODE SAVED =>', email, '| code:', code); // طباعة الكود المحفوظ للتحقق في Logs

    const url = GOOGLE_SCRIPT_URL + '?email=' + encodeURIComponent(email) + '&code=' + encodeURIComponent(code);
    const response = await fetch(url, { method: 'GET', redirect: 'follow' }); // إرسال الطلب لسكربت غوغل
    const text = await response.text();
    console.log('Google Script Status:', response.status, 'Body:', text);

    if (!response.ok || text.includes('<!DOCTYPE html>') || text.includes('Exception')) {
      return res.status(500).json({
        success: false,
        message: 'Google Error (' + response.status + '): ' + text.substring(0, 120)
      });
    }

    res.json({ success: true });
  } catch (err) {
    console.error('Email Error:', err);
    res.status(500).json({ success: false, message: 'Server Error: ' + err.message });
  }
});

// =========================================================
// غرفة 2: إنشاء حساب جديد
// =========================================================
app.post('/api/register', async function(req, res) {
  const b = req.body;
  const email = (b.email || '').trim().toLowerCase();
  const inputCode = String(b.code || '').trim(); // تنظيف الكود المدخل من أي فراغات

  try {
    const saved = await codesCol.findOne({ email: email }); // جلب الكود المحفوظ من السحابة
    console.log('REGISTER CHECK =>', email, '| input:', inputCode, '| saved:', saved); // طباعة المقارنة في Logs
    if (!saved || saved.code !== inputCode) { // فحص مطابقة الكود
      return res.status(400).json({ success: false, message: 'Wrong verification code!' });
    }

    const existing = await usersCol.findOne({ // فحص إذا الإيميل أو السيريال موجود مسبقاً
      $or: [{ email: email }, { serial_id: b.serial_id }]
    });

    if (existing) {
      return res.status(400).json({ success: false, message: 'Email or Serial already exists!' });
    }

    await usersCol.insertOne({ // إدخال الحساب الجديد في MongoDB Atlas
      serial_id: b.serial_id,
      username: b.username,
      email: email,
      password: b.password,
      robot_name: 'Pika',
      default_persona: 'Cute & Gentle 🥰'
    });

    await codesCol.deleteOne({ email: email }); // مسح الكود بعد استخدامه بنجاح
    res.json({ success: true, serial_id: b.serial_id });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Error creating account: ' + err.message });
  }
});

// =========================================================
// غرفة 3: تسجيل الدخول
// =========================================================
app.post('/api/login', async function(req, res) {
  const b = req.body;
  const email = (b.email || '').trim().toLowerCase();

  try {
    const user = await usersCol.findOne( // البحث عن الحساب المطابق للإيميل وكلمة السر
      { email: email, password: b.password },
      { projection: { _id: 0 } } // استثناء حقل _id الداخلي من الرد
    );

    if (user) {
      res.json({ success: true, user: user });
    } else {
      res.status(401).json({ success: false, message: 'Invalid email or password!' });
    }
  } catch (err) {
    res.status(500).json({ success: false, message: 'Login error: ' + err.message });
  }
});

// =========================================================
// غرفة 4: إعادة تعيين كلمة السر
// =========================================================
app.post('/api/reset-password', async function(req, res) {
  const b = req.body;
  const email = (b.email || '').trim().toLowerCase();
  const inputCode = String(b.code || '').trim(); // تنظيف الكود المدخل من أي فراغات

  try {
    const saved = await codesCol.findOne({ email: email }); // جلب الكود المحفوظ من السحابة
    console.log('RESET CHECK =>', email, '| input:', inputCode, '| saved:', saved); // طباعة المقارنة في Logs
    if (!saved || saved.code !== inputCode) { // التأكد إن الكود مطابق
      return res.status(400).json({ success: false, message: 'Wrong verification code!' });
    }

    const result = await usersCol.updateOne( // تحديث كلمة السر في السحابة
      { email: email },
      { $set: { password: b.new_password } }
    );

    if (result.matchedCount === 0) { // إذا الإيميل غير موجود بالقاعدة
      return res.status(404).json({ success: false, message: 'Email not found!' });
    }

    await codesCol.deleteOne({ email: email }); // مسح الكود بعد استخدامه
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false, message: 'Error resetting password!' });
  }
});

// =========================================================
// غرفة 5: تحديث اسم وشخصية الروبوت الافتراضية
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
// غرفة 6: إضافة فرد عائلة جديد
// =========================================================
app.post('/api/members', async function(req, res) {
  const b = req.body;
  const newId = Date.now(); // توليد رقم تعريفي عددي فريد متوافق مع index.html

  try {
    await membersCol.insertOne({ // إدخال الفرد الجديد في السحابة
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
// غرفة 7: جلب بيانات الروبوت وأفراد العائلة
// =========================================================
app.get('/api/robot-data/:serial_id', async function(req, res) {
  const serial_id = req.params.serial_id;

  try {
    const user = await usersCol.findOne( // جلب بيانات الروبوت بدون كلمة السر
      { serial_id: serial_id },
      { projection: { _id: 0, password: 0 } }
    );

    if (!user) {
      return res.status(404).json({ success: false, message: 'Robot Serial not found' });
    }

    const members = await membersCol // جلب جميع أفراد العائلة لهذا السيريال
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
// غرفة 8: حذف فرد عائلة وكل سجلاته اليومية
// =========================================================
app.delete('/api/members/:id', async function(req, res) {
  const memberId = parseInt(req.params.id, 10);
  try {
    await logsCol.deleteMany({ member_id: memberId }); // حذف جميع تقارير الفرد أولاً
    await membersCol.deleteOne({ id: memberId }); // حذف الفرد نفسه
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false });
  }
});

// =========================================================
// غرفة 9: جلب جميع السجلات اليومية الخاصة بفرد معين
// =========================================================
app.get('/api/members/:id/logs', async function(req, res) {
  const memberId = parseInt(req.params.id, 10);
  try {
    const logs = await logsCol
      .find({ member_id: memberId }, { projection: { _id: 0 } })
      .sort({ id: -1 }) // ترتيب من الأحدث للأقدم
      .toArray();

    res.json({ success: true, logs: logs });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// =========================================================
// غرفة 10: إضافة سجل يومي جديد (من موديل الـ AI أو للتجربة)
// =========================================================
app.post('/api/members/:id/logs', async function(req, res) {
  const memberId = parseInt(req.params.id, 10);
  const b = req.body;
  const newLogId = Date.now(); // رقم عددي فريد للسجل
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
// غرفة 11: حذف سجل يومي معين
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
    process.exit(1); // إيقاف السيرفر مع إظهار السبب في Logs
  });