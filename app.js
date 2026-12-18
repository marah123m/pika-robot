// =========================================================
// استدعاء المكتبات الأساسية لتشغيل السيرفر وقاعدة البيانات وMQTT
// =========================================================
const express = require('express'); // مكتبة Express لبناء السيرفر واستقبال الطلبات
const cors = require('cors'); // مكتبة CORS للسماح بالاتصال من المتصفح أو أجهزة خارجية
const { MongoClient } = require('mongodb'); // عميل MongoDB الرسمي للاتصال بالسحابة (Atlas)
const mqtt = require('mqtt'); // مكتبة MQTT لربط السيرفر مباشرةً بالروبوت حتى لو الموقع مغلق

const app = express(); // إنشاء تطبيق السيرفر
const PORT = process.env.PORT || 3000; // رقم المنفذ من Render أو 3000 محلياً

const MONGO_URI = process.env.MONGO_URI; // رابط الاتصال بـ MongoDB Atlas
const DB_NAME = 'pika_robot_db'; // اسم قاعدة البيانات

// إعدادات MQTT المشتركة مع Wokwi
const MQTT_BROKER_URL = 'mqtt://broker.hivemq.com:1883';
const MQTT_TOPIC = 'robot/marah/data';
const DEFAULT_SERIAL_ID = 'PIKA-1301-324'; // السيريال الافتراضي لحفظ القراءات التلقائية
let lastServerSave = 0; // لتحديد فاصل دقيقة واحدة بين كل حفظ بقاعدة البيانات

// رابط سكربت غوغل لإرسال كود التحقق
const GOOGLE_SCRIPT_URL = 'https://script.google.com/macros/s/AKfycbz8IASoWALg7oTee6WM4TG6D5oWoR-PGRtoiAiUFdv97xKO3yVJHfr_Yr3L2gG56F8v/exec';

const verificationCodes = {}; // تخزين مؤقت لكود التحقق مقابل كل إيميل

// =========================================================
// إعدادات السيرفر الوسطية (Middleware)
// =========================================================
app.use(cors());
app.use(express.json({ limit: '10mb' }));
app.use(express.static(__dirname));

let db = null;
let usersCol = null;
let membersCol = null;
let logsCol = null;
let sensorHistoryCol = null;

// =========================================================
// دالة مساعدة لحفظ/تحديث سجل الحساسات اليومي وتقييم المنزل
// =========================================================
async function saveDailySensorLog(serial_id, b) {
  const today = new Date().toISOString().slice(0, 10); // YYYY-MM-DD
  const nowTime = new Date().toISOString().slice(11, 16); // HH:MM

  const homeStatus = (b.gas > 2000 || b.temp >= 45 || b.temp < 20 || b.hum > 75)
    ? 'Danger'
    : (b.gas > 1500 || b.temp >= 38 || b.hum > 65)
      ? 'Warning'
      : 'Safe';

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
    { upsert: true } // ينشئ سجل اليوم أو يحدّثه
  );

  // تنظيف تلقائي لأي سجل أقدم من مدة الاحتفاظ المختارة للمستخدم (الافتراضي 365 يوم)
  const user = await usersCol.findOne(
    { serial_id: serial_id },
    { projection: { retention_days: 1 } }
  );
  const retentionDays = (user && user.retention_days) ? parseInt(user.retention_days, 10) : 365;
  const cutoff = new Date(Date.now() - retentionDays * 86400000).toISOString().slice(0, 10);
  await sensorHistoryCol.deleteMany({ serial_id: serial_id, date: { $lt: cutoff } });

  return { date: today, home_status: homeStatus };
}

// =========================================================
// دالة الاتصال بـ MongoDB Atlas ثم ربط السيرفر بـ MQTT
// =========================================================
async function initDatabase() {
  if (!MONGO_URI) {
    throw new Error('MONGO_URI environment variable is missing!');
  }

  const client = new MongoClient(MONGO_URI);
  await client.connect();

  db = client.db(DB_NAME);
  usersCol = db.collection('users');
  membersCol = db.collection('family_members');
  logsCol = db.collection('member_logs');
  sensorHistoryCol = db.collection('sensor_history');

  console.log('Connected to MongoDB Atlas successfully!');

  // اتصال السيرفر مباشرةً بـ HiveMQ لاستقبال وتخزين القراءات 24/7 حتى لو الموقع مغلق
  const mqttClient = mqtt.connect(MQTT_BROKER_URL);

  mqttClient.on('connect', function() {
    mqttClient.subscribe(MQTT_TOPIC);
    console.log('Server MQTT Connected & Subscribed to', MQTT_TOPIC);
  });

  mqttClient.on('message', async function(topic, message) {
    if (topic !== MQTT_TOPIC) return;
    const now = Date.now();
    // حفظ مرة كل دقيقة لتخفيف الضغط على MongoDB
    if (now - lastServerSave < 60000) return;
    lastServerSave = now;

    try {
      const b = JSON.parse(message.toString());
      const serial_id = b.serial_id || DEFAULT_SERIAL_ID;
      const result = await saveDailySensorLog(serial_id, b);
      console.log('Auto-saved daily sensor log from MQTT:', serial_id, result.date, result.home_status);
    } catch (err) {
      console.error('Server MQTT save error:', err.message);
    }
  });
}

// =========================================================
// 1. إرسال كود التحقق عبر الإيميل
// =========================================================
app.post('/api/send-code', async function(req, res) {
  const email = (req.body.email || '').trim().toLowerCase();
  const code = Math.floor(1000 + Math.random() * 9000).toString();
  verificationCodes[email] = code;

  try {
    const url = GOOGLE_SCRIPT_URL + '?email=' + encodeURIComponent(email) + '&code=' + encodeURIComponent(code);
    const response = await fetch(url, { method: 'GET', redirect: 'follow' });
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
// 2. إنشاء حساب جديد
// =========================================================
app.post('/api/register', async function(req, res) {
  const b = req.body;
  const email = (b.email || '').trim().toLowerCase();

  if (verificationCodes[email] !== b.code) {
    return res.status(400).json({ success: false, message: 'Wrong verification code!' });
  }

  try {
    const existing = await usersCol.findOne({
      $or: [{ email: email }, { serial_id: b.serial_id }]
    });

    if (existing) {
      return res.status(400).json({ success: false, message: 'Email or Serial already exists!' });
    }

    await usersCol.insertOne({
      serial_id: b.serial_id,
      username: b.username,
      email: email,
      password: b.password,
      robot_name: 'Pika',
      default_persona: 'Cute & Gentle 🥰',
      retention_days: 365 // الافتراضي سنة كاملة
    });

    delete verificationCodes[email];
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
    const user = await usersCol.findOne(
      { email: email, password: b.password },
      { projection: { _id: 0 } }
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
// 4. إعادة تعيين كلمة السر
// =========================================================
app.post('/api/reset-password', async function(req, res) {
  const b = req.body;
  const email = (b.email || '').trim().toLowerCase();

  if (verificationCodes[email] !== b.code) {
    return res.status(400).json({ success: false, message: 'Wrong verification code!' });
  }

  try {
    const result = await usersCol.updateOne(
      { email: email },
      { $set: { password: b.new_password } }
    );

    if (result.matchedCount === 0) {
      return res.status(404).json({ success: false, message: 'Email not found!' });
    }

    delete verificationCodes[email];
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
  const newId = Date.now();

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
    const user = await usersCol.findOne(
      { serial_id: serial_id },
      { projection: { _id: 0, password: 0 } }
    );

    if (!user) {
      return res.status(404).json({ success: false, message: 'Robot Serial not found' });
    }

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
  const memberId = parseInt(req.params.id, 10);
  try {
    await logsCol.deleteMany({ member_id: memberId });
    await membersCol.deleteOne({ id: memberId });
    res.json({ success: true });
  } catch (err) {
    res.status(500).json({ success: false });
  }
});

// =========================================================
// 9. جلب السجلات اليومية الخاصة بفرد معين
// =========================================================
app.get('/api/members/:id/logs', async function(req, res) {
  const memberId = parseInt(req.params.id, 10);
  try {
    const logs = await logsCol
      .find({ member_id: memberId }, { projection: { _id: 0 } })
      .sort({ id: -1 })
      .toArray();

    res.json({ success: true, logs: logs });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// =========================================================
// 10. إضافة سجل تفاعل يومي جديد لمجلد الفرد
// =========================================================
app.post('/api/members/:id/logs', async function(req, res) {
  const memberId = parseInt(req.params.id, 10);
  const b = req.body;
  const newLogId = Date.now();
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
// 12. حفظ سجل الحساسات اليومي وتقييم المنزل عبر HTTP أيضاً
// =========================================================
app.post('/api/sensors/log', async function(req, res) {
  const b = req.body;
  const serial_id = b.serial_id;
  if (!serial_id) {
    return res.status(400).json({ success: false, message: 'Missing serial_id' });
  }

  try {
    const result = await saveDailySensorLog(serial_id, b);
    res.json({ success: true, date: result.date, home_status: result.home_status });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// =========================================================
// 13. جلب سجل الحساسات اليومي وتقييم المنزل
// =========================================================
app.get('/api/sensors/history/:serial_id', async function(req, res) {
  const serial_id = req.params.serial_id;
  try {
    const user = await usersCol.findOne(
      { serial_id: serial_id },
      { projection: { retention_days: 1 } }
    );
    const retentionDays = (user && user.retention_days) ? parseInt(user.retention_days, 10) : 365;

    const days = parseInt(req.query.days, 10) || retentionDays;
    const cutoff = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);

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
  const days = Math.max(7, Math.min(3650, parseInt(retention_days, 10) || 365));

  try {
    await usersCol.updateOne({ serial_id: serial_id }, { $set: { retention_days: days } });

    const cutoff = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10);
    await sensorHistoryCol.deleteMany({ serial_id: serial_id, date: { $lt: cutoff } });

    res.json({ success: true, retention_days: days });
  } catch (err) {
    res.status(500).json({ success: false, error: err.message });
  }
});

// =========================================================
// تشغيل قاعدة البيانات وMQTT أولاً ثم تشغيل السيرفر
// =========================================================
initDatabase()
  .then(function() {
    app.listen(PORT, function() {
      console.log('Server is running on port ' + PORT);
    });
  })
  .catch(function(err) {
    console.error('Failed to connect to MongoDB Atlas:', err);
    process.exit(1);
  });