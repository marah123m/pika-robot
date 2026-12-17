const express = require('express'); // استدعاء مكتبة Express لبناء السيرفر ومسارات الـ API
const cors = require('cors'); // استدعاء مكتبة CORS للسماح للمتصفح والأجهزة بالاتصال بالسيرفر بدون حظر
const fs = require('fs'); // استدعاء مكتبة التعامل مع الملفات (قراءة/كتابة ملف قاعدة البيانات)
const path = require('path'); // استدعاء مكتبة المسارات لتحديد مكان الملفات بشكل صحيح على أي نظام
const initSqlJs = require('sql.js'); // استدعاء مكتبة SQLite اللي بتشتغل بـ JavaScript (sql.js)

const app = express(); // إنشاء تطبيق السيرفر الرئيسي
const PORT = process.env.PORT || 3000; // رقم المنفذ: يأخذه من Render أو يستخدم 3000 محلياً
const DB_FILE = path.join(__dirname, 'database.db'); // المسار الكامل لملف قاعدة البيانات جنب app.js

const GOOGLE_SCRIPT_URL = 'https://script.google.com/macros/s/AKfycbz8IASoWALg7oTee6WM4TG6D5oWoR-PGRtoiAiUFdv97xKO3yVJHfr_Yr3L2gG56F8v/exec'; // رابط سكربت غوغل المسؤول عن إرسال إيميل كود التحقق

const verificationCodes = {}; // كائن مؤقت بالذاكرة لتخزين كود التحقق لكل إيميل (Email -> Code)

app.use(cors()); // تفعيل CORS لجميع الطلبات القادمة للسيرفر
app.use(express.json({ limit: '10mb' })); // السماح للسيرفر بقراءة البيانات المرسلة بصيغة JSON (بحجم أقصى 10MB)
app.use(express.static(__dirname)); // عرض ملفات الواجهة الثابتة مثل index.html من نفس المجلد

let db = null; // متغير لحفظ الاتصال بقاعدة البيانات (يبدأ فارغ حتى يتم تحميلها)

function saveDatabase() { // دالة لحفظ نسخة قاعدة البيانات من الذاكرة إلى ملف database.db
  if (!db) return; // إذا قاعدة البيانات غير جاهزة، اخرج فوراً
  const data = db.export(); // تصدير بيانات القاعدة على شكل مصفوفة بايتات
  fs.writeFileSync(DB_FILE, Buffer.from(data)); // كتابة البيانات داخل الملف database.db على القرص
}

async function initDatabase() { // دالة تهيئة قاعدة البيانات وإنشاء الجداول عند تشغيل السيرفر
  const SQL = await initSqlJs(); // تشغيل محرك sql.js وانتظار تحميله

  if (fs.existsSync(DB_FILE)) { // إذا ملف database.db موجود مسبقاً
    const fileBuffer = fs.readFileSync(DB_FILE); // قراءة محتوى الملف
    db = new SQL.Database(fileBuffer); // فتح قاعدة البيانات الموجودة مع كل بياناتها السابقة
  } else { // إذا الملف غير موجود (أول تشغيل)
    db = new SQL.Database(); // إنشاء قاعدة بيانات جديدة فارغة
  }

  db.run( // إنشاء جدول المستخدمين (الأهل/الحسابات) إذا ما كان موجود
    'CREATE TABLE IF NOT EXISTS users (' +
    'serial_id TEXT PRIMARY KEY, ' + // الرقم التسلسلي الفريد للروبوت (مفتاح أساسي)
    'username TEXT, ' + // اسم المستخدم (الأب/الأم)
    'email TEXT UNIQUE, ' + // الإيميل (لا يتكرر)
    'password TEXT, ' + // كلمة السر
    'robot_name TEXT DEFAULT "Pika", ' + // اسم الروبوت الافتراضي
    'default_persona TEXT DEFAULT "Cute & Gentle 🥰"' + // الشخصية الافتراضية للروبوت
    ')'
  );

  db.run( // إنشاء جدول أفراد العائلة إذا ما كان موجود
    'CREATE TABLE IF NOT EXISTS family_members (' +
    'id INTEGER PRIMARY KEY AUTOINCREMENT, ' + // رقم تعريفي تلقائي لكل فرد
    'serial_id TEXT, ' + // ربط الفرد بسيريال الروبوت التابع له
    'name TEXT, ' + // اسم الفرد
    'gender TEXT, ' + // الجنس
    'age INTEGER, ' + // العمر
    'religion TEXT, ' + // الديانة / القيم
    'persona TEXT, ' + // شخصية الروبوت المخصصة لهذا الفرد
    'health TEXT, ' + // الملاحظات الصحية والحساسية
    'behavior TEXT, ' + // الأهداف والمعايير السلوكية
    'voice_status TEXT, ' + // حالة تسجيل بصمة الصوت
    'avatar TEXT' + // إيموجي الفرد
    ')'
  );

  db.run( // إنشاء جدول السجلات اليومية وتحليلات الـ AI لكل فرد/طفل
    'CREATE TABLE IF NOT EXISTS member_logs (' +
    'id INTEGER PRIMARY KEY AUTOINCREMENT, ' + // رقم تعريفي تلقائي لكل سجل/تقرير
    'member_id INTEGER, ' + // رقم الفرد المرتبط بهذا السجل (من جدول family_members)
    'serial_id TEXT, ' + // الرقم التسلسلي للروبوت
    'log_date TEXT, ' + // تاريخ ووقت التقرير
    'conversations TEXT, ' + // ملخص المحادثات والتفاعل اليومي
    'robot_notes TEXT, ' + // ملاحظات الروبوت
    'behavior_category TEXT, ' + // تصنيف السلوك
    'analytics TEXT, ' + // التحليلات المحتملة من موديل الـ AI
    'recommendations TEXT' + // التوصيات من موديل الـ AI
    ')'
  );

  saveDatabase(); // حفظ الجداول الجديدة في الملف database.db
  console.log('Connected to SQLite (sql.js) database.'); // رسالة تأكيد في سجل السيرفر (Logs)
}

// =========================================================
// غرفة 1: إرسال كود التحقق عبر الإيميل (للتسجيل أو نسيان كلمة السر)
// =========================================================
app.post('/api/send-code', async function(req, res) {
  const email = req.body.email; // قراءة الإيميل المرسل من الواجهة
  const code = Math.floor(1000 + Math.random() * 9000).toString(); // توليد كود عشوائي من 4 أرقام كنص
  verificationCodes[email] = code; // تخزين الكود بالذاكرة مقابل هذا الإيميل

  try {
    const url = GOOGLE_SCRIPT_URL + '?email=' + encodeURIComponent(email) + '&code=' + encodeURIComponent(code); // تجهيز رابط سكربت غوغل مع الإيميل والكود
    const response = await fetch(url, { // إرسال الطلب إلى سكربت غوغل لإرسال الإيميل
      method: 'GET',
      redirect: 'follow' // متابعة إعادة التوجيه من غوغل تلقائياً
    });

    const text = await response.text(); // قراءة الرد النصي من غوغل
    console.log('Google Script Status:', response.status, 'Body:', text); // طباعة النتيجة في Logs للمراقبة

    if (!response.ok || text.includes('<!DOCTYPE html>') || text.includes('Exception')) { // التأكد إن غوغل ما رجّع خطأ
      return res.status(500).json({
        success: false,
        message: 'Google Error (' + response.status + '): ' + text.substring(0, 120)
      });
    }

    res.json({ success: true }); // إعلام الواجهة إن الإيميل انبعت بنجاح
  } catch (err) {
    console.error('Email Error:', err); // طباعة الخطأ في Logs
    res.status(500).json({ success: false, message: 'Server Error: ' + err.message }); // إرجاع رسالة الخطأ للواجهة
  }
});

// =========================================================
// غرفة 2: إنشاء حساب جديد بعد التحقق من الكود
// =========================================================
app.post('/api/register', function(req, res) {
  const b = req.body; // اختصار للبيانات القادمة من الواجهة
  if (verificationCodes[b.email] !== b.code) { // التحقق إن الكود المدخل مطابق للكود المخزّن
    return res.status(400).json({ success: false, message: 'Wrong verification code!' });
  }

  try {
    const check = db.prepare('SELECT serial_id FROM users WHERE email = ? OR serial_id = ?'); // فحص إذا الإيميل أو السيريال موجود مسبقاً
    check.bind([b.email, b.serial_id]); // تعبئة القيم بدلاً من علامات الاستفهام
    if (check.step()) { // إذا وجد نتيجة مكررة
      check.free(); // تحرير الاستعلام من الذاكرة
      return res.status(400).json({ success: false, message: 'Email or Serial already exists!' });
    }
    check.free(); // تحرير الاستعلام

    db.run( // إدخال الحساب الجديد في جدول users
      'INSERT INTO users (serial_id, username, email, password, robot_name, default_persona) VALUES (?, ?, ?, ?, ?, ?)',
      [b.serial_id, b.username, b.email, b.password, 'Pika', 'Cute & Gentle 🥰']
    );
    delete verificationCodes[b.email]; // مسح الكود المؤقت بعد استخدامه
    saveDatabase(); // حفظ التغيير في database.db
    res.json({ success: true, serial_id: b.serial_id }); // إرجاع نجاح التسجيل للواجهة
  } catch (err) {
    res.status(400).json({ success: false, message: 'Email or Serial already exists!' });
  }
});

// =========================================================
// غرفة 3: تسجيل الدخول
// =========================================================
app.post('/api/login', function(req, res) {
  const b = req.body; // قراءة الإيميل وكلمة السر من الواجهة
  const stmt = db.prepare('SELECT * FROM users WHERE email = ? AND password = ?'); // تجهيز استعلام البحث عن المستخدم
  stmt.bind([b.email, b.password]); // ربط الإيميل وكلمة السر بالاستعلام

  if (stmt.step()) { // إذا تطابق الإيميل وكلمة السر
    const user = stmt.getAsObject(); // تحويل الصف إلى كائن JavaScript
    stmt.free(); // تحرير الاستعلام
    res.json({ success: true, user: user }); // إرسال بيانات الحساب للواجهة
  } else { // إذا البيانات غلط
    stmt.free(); // تحرير الاستعلام
    res.status(401).json({ success: false, message: 'Invalid email or password!' }); // إرجاع خطأ دخول غير مصرح
  }
});

// =========================================================
// غرفة 4: إعادة تعيين كلمة السر باستخدام كود الإيميل
// =========================================================
app.post('/api/reset-password', function(req, res) {
  const b = req.body; // قراءة الإيميل، الكود، وكلمة السر الجديدة
  if (verificationCodes[b.email] !== b.code) { // التأكد إن الكود صحيح
    return res.status(400).json({ success: false, message: 'Wrong verification code!' });
  }

  try {
    const check = db.prepare('SELECT email FROM users WHERE email = ?'); // التأكد إن الإيميل مسجّل أصلاً
    check.bind([b.email]);
    if (!check.step()) { // إذا الإيميل غير موجود بالقاعدة
      check.free();
      return res.status(404).json({ success: false, message: 'Email not found!' });
    }
    check.free();

    db.run('UPDATE users SET password = ? WHERE email = ?', [b.new_password, b.email]); // تحديث كلمة السر في جدول users
    delete verificationCodes[b.email]; // مسح الكود المؤقت بعد استخدامه
    saveDatabase(); // حفظ التعديل في database.db
    res.json({ success: true }); // إرجاع نجاح التغيير للواجهة
  } catch (err) {
    res.status(500).json({ success: false, message: 'Error resetting password!' });
  }
});

// =========================================================
// غرفة 5: تحديث اسم وشخصية الروبوت الافتراضية
// =========================================================
app.post('/api/robot-config', function(req, res) {
  const b = req.body; // قراءة الاسم الجديد والشخصية ورقم السيريال
  try {
    db.run( // تحديث إعدادات الروبوت في جدول users
      'UPDATE users SET robot_name = ?, default_persona = ? WHERE serial_id = ?',
      [b.robot_name, b.default_persona, b.serial_id]
    );
    saveDatabase(); // حفظ التعديل
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false });
  }
});

// =========================================================
// غرفة 6: إضافة فرد عائلة جديد
// =========================================================
app.post('/api/members', function(req, res) {
  const b = req.body; // قراءة تفاصيل الفرد الجديد من الواجهة
  try {
    db.run( // إدخال الفرد الجديد في جدول family_members
      'INSERT INTO family_members (serial_id, name, gender, age, religion, persona, health, behavior, voice_status, avatar) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      [b.serial_id, b.name, b.gender || 'Member', b.age, b.religion, b.persona, b.health, b.behavior, b.voice_status, b.avatar]
    );
    const idRes = db.exec('SELECT last_insert_rowid() AS id'); // جلب رقم الـ id التلقائي للفرد اللي انضاف
    const lastId = idRes[0].values[0][0]; // استخراج الرقم من النتيجة
    saveDatabase(); // حفظ القاعدة
    res.json({ success: true, id: lastId }); // إرجاع النجاح مع رقم الفرد الجديد
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// =========================================================
// غرفة 7: جلب بيانات الروبوت وكل أفراد العائلة (للواجهة وللروبوت)
// =========================================================
app.get('/api/robot-data/:serial_id', function(req, res) {
  const serial_id = req.params.serial_id; // قراءة السيريال من الرابط
  const userStmt = db.prepare('SELECT serial_id, username, robot_name, default_persona FROM users WHERE serial_id = ?'); // جلب بيانات الروبوت بدون كلمة السر
  userStmt.bind([serial_id]);

  if (!userStmt.step()) { // إذا السيريال غير موجود
    userStmt.free();
    return res.status(404).json({ success: false, message: 'Robot Serial not found' });
  }
  const user = userStmt.getAsObject(); // حفظ بيانات الحساب/الروبوت
  userStmt.free();

  const memStmt = db.prepare('SELECT * FROM family_members WHERE serial_id = ?'); // جلب كل أفراد العائلة المرتبطين بهذا السيريال
  memStmt.bind([serial_id]);
  const members = []; // مصفوفة لتجميع الأفراد
  while (memStmt.step()) { // المرور على كل صف موجود
    members.push(memStmt.getAsObject()); // إضافة الفرد للمصفوفة
  }
  memStmt.free();

  res.json({ // إرسال بيانات الروبوت والأفراد للواجهة أو للروبوت
    success: true,
    robot: user,
    family_members: members
  });
});

// =========================================================
// غرفة 8: حذف فرد عائلة وكل سجلاته اليومية
// =========================================================
app.delete('/api/members/:id', function(req, res) {
  try {
    db.run('DELETE FROM member_logs WHERE member_id = ?', [req.params.id]); // حذف تقارير هذا الفرد أولاً حتى ما تضل يتيمة
    db.run('DELETE FROM family_members WHERE id = ?', [req.params.id]); // حذف الفرد من جدول العائلة
    saveDatabase(); // حفظ التعديل
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false });
  }
});

// =========================================================
// غرفة 9: جلب جميع السجلات اليومية الخاصة بمجلد طفل/فرد معين
// =========================================================
app.get('/api/members/:id/logs', function(req, res) {
  const memberId = parseInt(req.params.id, 10); // تحويل رقم الفرد من الرابط إلى عدد صحيح
  try {
    const stmt = db.prepare('SELECT * FROM member_logs WHERE member_id = ? ORDER BY id DESC'); // جلب تقاريره مرتبة من الأحدث للأقدم
    stmt.bind([memberId]);
    const logs = []; // مصفوفة لتجميع التقارير
    while (stmt.step()) { // المرور على كل سجل
      logs.push(stmt.getAsObject()); // إضافته للمصفوفة
    }
    stmt.free();
    res.json({ success: true, logs: logs }); // إرجاع كل التقارير للواجهة
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// =========================================================
// غرفة 10: إضافة سجل يومي جديد (يُستدعى من موديل الـ AI أو للتجربة)
// =========================================================
app.post('/api/members/:id/logs', function(req, res) {
  const memberId = parseInt(req.params.id, 10); // رقم الفرد من الرابط
  const b = req.body; // قراءة تفاصيل التقرير المرسلة
  const nowStr = b.log_date || new Date().toISOString().slice(0, 16).replace('T', ' '); // استخدام التاريخ المرسل أو الوقت الحالي

  try {
    db.run( // إدخال التقرير الجديد في جدول member_logs
      'INSERT INTO member_logs (member_id, serial_id, log_date, conversations, robot_notes, behavior_category, analytics, recommendations) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [
        memberId,
        b.serial_id || '',
        nowStr,
        b.conversations || 'No conversation summary provided.',
        b.robot_notes || 'No specific notes.',
        b.behavior_category || 'Neutral',
        b.analytics || 'Pending AI analysis.',
        b.recommendations || 'No recommendations yet.'
      ]
    );
    const idRes = db.exec('SELECT last_insert_rowid() AS id'); // جلب رقم السجل الجديد
    const lastId = idRes[0].values[0][0];
    saveDatabase(); // حفظ القاعدة
    res.json({ success: true, id: lastId, log_date: nowStr }); // إرجاع النجاح وتاريخ السجل
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// =========================================================
// غرفة 11: حذف سجل يومي معين من مجلد الفرد
// =========================================================
app.delete('/api/logs/:logId', function(req, res) {
  try {
    db.run('DELETE FROM member_logs WHERE id = ?', [req.params.logId]); // حذف السجل المطلوب فقط حسب رقمه
    saveDatabase(); // حفظ القاعدة
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false });
  }
});

// =========================================================
// تشغيل قاعدة البيانات أولاً، ثم تشغيل السيرفر للاستماع للطلبات
// =========================================================
initDatabase().then(function() { // انتظار جاهزية قاعدة البيانات أولاً
  app.listen(PORT, function() { // تشغيل السيرفر على المنفذ المحدد
    console.log('Server is running on port ' + PORT); // طباعة رسالة التأكيد في Logs
  });
});