require('dotenv').config();

const express = require('express');
const session = require('express-session');
const bcrypt = require('bcrypt');
const path = require('path');
const pool = require('./db'); // เชื่อมต่อ Database
const multer = require('multer');
const fs = require('fs'); // ✅ เพิ่ม fs เข้ามา

const app = express();
const port = Number(process.env.PORT || 3000);
const sessionSecret = process.env.SESSION_SECRET;
const paymentQrUrl = process.env.PAYMENT_QR_URL?.trim() || null;

if (!sessionSecret || sessionSecret.length < 32) {
  throw new Error('SESSION_SECRET must contain at least 32 characters');
}

if (process.env.NODE_ENV === 'production') {
  app.set('trust proxy', 1);
}

// ----------------------------------------
// 1. Configurations & Middleware
// ----------------------------------------
app.set('view engine', 'ejs');
app.set('views', path.join(__dirname, 'views'));
app.use(express.static(path.join(__dirname, 'public')));

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

app.use(session({
  secret: sessionSecret,
  resave: false,
  saveUninitialized: false,
  cookie: {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    maxAge: 1000 * 60 * 60 * 8,
  },
}));

// ------------------------------
// Multer Upload Config (✅ ย้ายมาไว้ข้างบน เพื่อให้ Route เรียกใช้ได้)
// ------------------------------
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    const uploadPath = path.join(__dirname, 'public', 'uploads');
    // เช็คว่ามี folder ไหม ถ้าไม่มีให้สร้าง
    if (!fs.existsSync(uploadPath)) {
      fs.mkdirSync(uploadPath, { recursive: true });
    }
    cb(null, uploadPath);
  },
  filename: (req, file, cb) => {
    const unique = Date.now() + '-' + Math.round(Math.random() * 1e9);
    const extensions = {
      'image/jpeg': '.jpg',
      'image/png': '.png',
      'image/webp': '.webp',
    };
    cb(null, unique + extensions[file.mimetype]);
  }
});
const upload = multer({
  storage,
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (req, file, cb) => {
    const allowedTypes = ['image/jpeg', 'image/png', 'image/webp'];
    if (!allowedTypes.includes(file.mimetype)) {
      return cb(new Error('รองรับเฉพาะไฟล์ JPG, PNG หรือ WebP'));
    }
    cb(null, true);
  },
});


// Middleware: เช็คว่าล็อกอินหรือยัง?
const isAuthenticated = (req, res, next) => {
  if (req.session.user) return next();
  res.redirect('/login');
};

// Middleware: เช็คว่าเป็น Admin หรือไม่?
const isAdmin = (req, res, next) => {
  if (req.session.user && req.session.user.role === 'admin') {
    return next();
  }
  res.status(403).send('Access Denied: คุณไม่มีสิทธิ์เข้าถึงหน้านี้');
};

// ----------------------------------------
// 2. Authentication Routes
// ----------------------------------------

// Login
app.get('/login', (req, res) => {
  res.render('login', { error: null });
});

app.post('/login', async (req, res) => {
  const { email, password } = req.body;
  try {
    const userResult = await pool.query('SELECT * FROM users WHERE email = $1', [email]);
    if (userResult.rows.length === 0) return res.render('login', { error: 'ไม่พบผู้ใช้งาน' });

    const user = userResult.rows[0];
    const match = await bcrypt.compare(password, user.password);
    if (!match) return res.render('login', { error: 'รหัสผ่านไม่ถูกต้อง' });

    req.session.user = user;

    // Redirect ตาม Role
    if (user.role === 'admin') {
      res.redirect('/admin/dashboard');
    } else {
      res.redirect('/');
    }
  } catch (err) {
    console.error(err);
    res.send('Error logging in');
  }
});

// Register Page
app.get('/register', (req, res) => {
  res.render('register', { error: null, success: null });
});

// Register Action: แยก General (Free) vs VIP (Paid)
app.post('/register', async (req, res) => {
  const { username, email, password, full_name, membership_type } = req.body;

  try {
    // Check Email ซ้ำ
    const checkUser = await pool.query('SELECT * FROM users WHERE email = $1', [email]);
    if (checkUser.rows.length > 0) return res.render('register', { error: 'อีเมลนี้ถูกใช้แล้ว', success: null });

    const hashedPassword = await bcrypt.hash(password, 10);

    // 🟢 กรณีที่ 1: General (สมัครฟรี) -> บันทึกลง DB เลย
    if (membership_type === 'general') {
      await pool.query(
        'INSERT INTO users (username, email, password, full_name, role, membership_type, application_fee) VALUES ($1, $2, $3, $4, $5, $6, $7)',
        [username, email, hashedPassword, full_name, 'customer', 'general', 0] // fee = 0
      );
      // ส่งไปหน้า Login เลย
      return res.render('login', { error: null, success: 'สมัครสมาชิก General สำเร็จ! เข้าสู่ระบบได้เลย' });
    }

    // 🟠 กรณีที่ 2: VIP (เสียเงิน) -> พักข้อมูลลง Session -> ส่งไปจ่ายเงิน
    const fee = 50;

    req.session.pendingRegistration = {
      action: 'register', // ✅ ระบุว่านี่คือการสมัครใหม่
      username, email, password: hashedPassword, full_name, membership_type,
      fee: fee
    };

    res.redirect('/payment'); // ไปหน้าสแกน QR

  } catch (err) {
    console.error(err);
    res.render('register', { error: 'เกิดข้อผิดพลาด', success: null });
  }
});

// Payment Page (แสดง QR Code)
app.get('/payment', (req, res) => {
  if (!req.session.pendingRegistration) return res.redirect('/register');
  res.render('payment', {
    data: req.session.pendingRegistration,
    error: null,
    paymentQrUrl,
  });
});

// Confirm Payment (ยืนยันการโอนเงิน + อัปโหลดสลิป)
// Confirm Payment (Updated: รองรับทั้ง Register และ Upgrade)
app.post('/payment/confirm', upload.single('slip'), async (req, res) => {
  const data = req.session.pendingRegistration;
  if (!data) return res.redirect('/register');

  try {
    // 1. ตรวจสอบไฟล์สลิป
    let slipUrl = null;
    if (req.file) {
      slipUrl = '/uploads/' + req.file.filename;
    } else {
      return res.render('payment', {
        data,
        error: 'กรุณาอัปโหลดหลักฐานการโอนเงิน',
        paymentQrUrl,
      });
    }

    // 2. แยก Logic ตาม Action
    if (data.action === 'register') {
      // 🟢 กรณีสมัครใหม่ (INSERT)
      await pool.query(
        'INSERT INTO users (username, email, password, full_name, role, membership_type, application_fee, payment_slip_url) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
        [data.username, data.email, data.password, data.full_name, 'customer', data.membership_type, data.fee, slipUrl]
      );

      res.render('login', { error: null, success: 'ชำระเงินเรียบร้อย! บัญชี VIP ของคุณพร้อมใช้งาน' });

    } else if (data.action === 'upgrade') {
      // 🔵 กรณีอัปเกรด (UPDATE)
      await pool.query(
        'UPDATE users SET membership_type = $1, application_fee = $2, payment_slip_url = $3 WHERE id = $4',
        ['vip', data.fee, slipUrl, data.userId]
      );

      // สำคัญ! อัปเดต Session ปัจจุบันด้วย ไม่งั้นหน้าเว็บจะไม่เปลี่ยนสถานะทันที
      req.session.user.membership_type = 'vip';
      req.session.user.application_fee = data.fee;

      res.redirect('/profile?success=อัปเกรดเป็น VIP เรียบร้อยแล้ว!');
    }

    // ล้าง Session ที่พักไว้
    delete req.session.pendingRegistration;

  } catch (err) {
    console.error(err);
    res.render('register', { error: 'เกิดข้อผิดพลาดในการบันทึก', success: null });
  }
});

// Logout
app.post('/logout', (req, res) => {
  req.session.destroy(() => res.redirect('/login'));
});

// ----------------------------------------
// 3. Customer Routes (หน้าบ้าน)
// ----------------------------------------

// หน้าแรก (แสดงสินค้า)
app.get('/', isAuthenticated, async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM products ORDER BY id DESC');
    res.render('home', {
      products: result.rows,
      user: req.session.user,
      success: req.query.success || null,
      error: req.query.error || null
    });
  } catch (err) {
    console.error(err);
    res.send('Database Error');
  }
});

// จองสินค้า (Booking)
app.post('/book/:id', isAuthenticated, async (req, res) => {
  const productId = req.params.id;
  const userId = req.session.user.id;
  let client;

  try {
    client = await pool.connect();
    await client.query('BEGIN');

    const productResult = await client.query(
      'UPDATE products SET stock = stock - 1 WHERE id = $1 AND stock > 0 RETURNING id',
      [productId],
    );

    if (productResult.rows.length === 0) {
      await client.query('ROLLBACK');
      return res.redirect('/?error=ไม่พบสินค้าหรือสินค้าหมดแล้วครับ');
    }

    await client.query(
      'INSERT INTO reservations (user_id, product_id, quantity) VALUES ($1, $2, 1)',
      [userId, productId],
    );
    await client.query('COMMIT');

    res.redirect('/?success=จองสินค้าสำเร็จ! ขอบคุณครับ');
  } catch (err) {
    if (client) await client.query('ROLLBACK');
    console.error(err);
    res.redirect('/?error=เกิดข้อผิดพลาดในการจอง');
  } finally {
    client?.release();
  }
});

// หน้าโปรไฟล์
app.get('/profile', isAuthenticated, async (req, res) => {
  const userId = req.session.user.id;
  try {
    const historyResult = await pool.query(`
      SELECT r.reservation_date, p.name, p.price, p.image_url, r.quantity
      FROM reservations r
      JOIN products p ON r.product_id = p.id
      WHERE r.user_id = $1
      ORDER BY r.reservation_date DESC
    `, [userId]);

    res.render('profile', {
      user: req.session.user,
      bookings: historyResult.rows,
      success: req.query.success || null,
      error: req.query.error || null
    });
  } catch (err) {
    console.error(err);
    res.send('Error');
  }
});

// เปลี่ยนรหัสผ่าน
app.post('/profile/change-password', isAuthenticated, async (req, res) => {
  const { oldPassword, newPassword } = req.body;
  const userId = req.session.user.id;

  try {
    const userResult = await pool.query('SELECT password FROM users WHERE id = $1', [userId]);
    const currentHash = userResult.rows[0].password;

    const match = await bcrypt.compare(oldPassword, currentHash);
    if (!match) return res.redirect('/profile?error=รหัสผ่านเดิมไม่ถูกต้อง');

    const newHash = await bcrypt.hash(newPassword, 10);
    await pool.query('UPDATE users SET password = $1 WHERE id = $2', [newHash, userId]);

    res.redirect('/profile?success=เปลี่ยนรหัสผ่านเรียบร้อยแล้ว');
  } catch (err) {
    console.error(err);
    res.redirect('/profile?error=เกิดข้อผิดพลาด');
  }
});

// ----------------------------------------
// Forgot Password System (Simple Version)
// ----------------------------------------

// 1. หน้ากรอกข้อมูลยืนยันตัวตน
app.get('/forgot-password', (req, res) => {
  res.render('forgot-password', { error: null });
});

// 2. ตรวจสอบข้อมูล (Email + Full Name)
app.post('/forgot-password', async (req, res) => {
  const { email, full_name } = req.body;
  try {
    // เช็คว่ามี User ที่อีเมลและชื่อตรงกันไหม
    const userResult = await pool.query(
      'SELECT * FROM users WHERE email = $1 AND full_name = $2',
      [email, full_name]
    );

    if (userResult.rows.length === 0) {
      return res.render('forgot-password', { error: 'ข้อมูลไม่ถูกต้อง (อีเมลหรือชื่อไม่ตรงกับในระบบ)' });
    }

    // ✅ ถ้าข้อมูลถูก: เก็บอีเมลไว้ใน Session ชั่วคราวเพื่ออนุญาตให้ไปหน้า Reset
    req.session.resetEmail = email;
    res.redirect('/reset-password');

  } catch (err) {
    console.error(err);
    res.render('forgot-password', { error: 'เกิดข้อผิดพลาด' });
  }
});

// 3. หน้าตั้งรหัสผ่านใหม่
app.get('/reset-password', (req, res) => {
  // ป้องกันคนแอบเข้าหน้านี้โดยไม่ผ่านขั้นตอนแรก
  if (!req.session.resetEmail) {
    return res.redirect('/forgot-password');
  }
  res.render('reset-password', { error: null });
});

// 4. บันทึกรหัสผ่านใหม่
app.post('/reset-password', async (req, res) => {
  const { newPassword } = req.body;
  const email = req.session.resetEmail; // เอาอีเมลจากที่พักไว้

  if (!email) return res.redirect('/forgot-password');

  try {
    const hashedPassword = await bcrypt.hash(newPassword, 10);

    // อัปเดตรหัสผ่านใน DB
    await pool.query('UPDATE users SET password = $1 WHERE email = $2', [hashedPassword, email]);

    // ล้าง Session ทิ้ง
    delete req.session.resetEmail;

    res.render('login', { error: null, success: 'รีเซ็ตรหัสผ่านสำเร็จ! กรุณาล็อกอินด้วยรหัสใหม่' });

  } catch (err) {
    console.error(err);
    res.render('reset-password', { error: 'เกิดข้อผิดพลาดในการบันทึก' });
  }
});

// Upgrade Action: เตรียมข้อมูลสำหรับจ่ายเงิน
app.post('/profile/upgrade', isAuthenticated, (req, res) => {
  // ถ้าเป็น VIP อยู่แล้ว ห้ามอัปเกรดซ้ำ
  if (req.session.user.membership_type === 'vip') {
    return res.redirect('/profile');
  }

  // เตรียมข้อมูลใส่ Session (เหมือนตอนสมัคร แต่ข้อมูลน้อยกว่า)
  req.session.pendingRegistration = {
    action: 'upgrade', // ✅ ระบุว่านี่คือการอัปเกรด
    userId: req.session.user.id, // ต้องใช้ ID เพื่อไป Update
    full_name: req.session.user.full_name,
    fee: 50,
    membership_type: 'vip' // เป้าหมายคือเป็น VIP
  };

  res.redirect('/payment'); // ส่งไปหน้าจ่ายเงินหน้าเดิมเลย (Reuse!)
});

// ----------------------------------------
// 4. Admin Routes (หลังบ้าน)
// ----------------------------------------

// Admin Dashboard
app.get('/admin/dashboard', isAuthenticated, isAdmin, async (req, res) => {
  try {
    const result = await pool.query('SELECT * FROM products ORDER BY id DESC');
    res.render('admin_dashboard', { products: result.rows, user: req.session.user });
  } catch (err) {
    res.send('Database Error');
  }
});

// Admin Report
app.get('/admin/report', isAuthenticated, isAdmin, async (req, res) => {
  const searchQuery = req.query.search;

  try {
    const topProducts = await pool.query(`
      SELECT p.name, SUM(r.quantity) as total_reserved
      FROM reservations r
      JOIN products p ON r.product_id = p.id
      GROUP BY p.id, p.name
      ORDER BY total_reserved DESC
      LIMIT 5
    `);

    let bookingsQuery = `
      SELECT r.reservation_date, u.full_name, u.username, p.name, r.quantity
      FROM reservations r
      JOIN users u ON r.user_id = u.id
      JOIN products p ON r.product_id = p.id
    `;

    let bookingsParams = [];

    if (searchQuery) {
      bookingsQuery += ` WHERE u.full_name ILIKE $1 OR u.username ILIKE $1 ORDER BY r.reservation_date DESC`;
      bookingsParams.push(`%${searchQuery}%`);
    } else {
      bookingsQuery += ` ORDER BY r.reservation_date DESC LIMIT 20`;
    }

    const allBookings = await pool.query(bookingsQuery, bookingsParams);

    res.render('admin_report', {
      topProducts: topProducts.rows,
      recentBookings: allBookings.rows,
      user: req.session.user,
      searchQuery: searchQuery || ''
    });

  } catch (err) {
    console.error(err);
    res.send('Error fetching reports');
  }
});

// Add Product
app.post('/admin/product/add', isAuthenticated, isAdmin, async (req, res) => {
  const { name, description, price, stock, image_url } = req.body;
  try {
    await pool.query(
      'INSERT INTO products (name, description, price, stock, image_url) VALUES ($1, $2, $3, $4, $5)',
      [name, description, price, stock, image_url]
    );
    res.redirect('/admin/dashboard');
  } catch (err) {
    console.error(err);
    res.send('เกิดข้อผิดพลาดในการเพิ่มสินค้า');
  }
});

// Delete Product
app.post('/admin/product/delete/:id', isAuthenticated, isAdmin, async (req, res) => {
  const { id } = req.params;
  try {
    await pool.query('DELETE FROM reservations WHERE product_id = $1', [id]);
    await pool.query('DELETE FROM products WHERE id = $1', [id]);
    res.redirect('/admin/dashboard');
  } catch (err) {
    console.error(err);
    res.send('เกิดข้อผิดพลาดในการลบสินค้า');
  }
});

// Edit Product Page
app.get('/admin/product/edit/:id', isAuthenticated, isAdmin, async (req, res) => {
  const { id } = req.params;
  try {
    const result = await pool.query('SELECT * FROM products WHERE id = $1', [id]);
    if (result.rows.length === 0) return res.send('ไม่พบสินค้านี้');
    res.render('edit_product', { product: result.rows[0] });
  } catch (err) {
    console.error(err);
    res.send('Error');
  }
});

// Update Product Action
app.post('/admin/product/update/:id', isAuthenticated, isAdmin, async (req, res) => {
  const { id } = req.params;
  const { name, description, price, stock, image_url } = req.body;
  try {
    await pool.query(
      'UPDATE products SET name=$1, description=$2, price=$3, stock=$4, image_url=$5 WHERE id=$6',
      [name, description, price, stock, image_url, id]
    );
    res.redirect('/admin/dashboard');
  } catch (err) {
    console.error(err);
    res.send('เกิดข้อผิดพลาดในการแก้ไข');
  }
});

// Admin: User Management
app.get('/admin/users', isAuthenticated, isAdmin, async (req, res) => {
  try {
    const result = await pool.query('SELECT id, username, full_name, email, role, membership_type, application_fee, created_at FROM users ORDER BY id ASC');

    res.render('admin_users', {
      usersList: result.rows,
      user: req.session.user
    });
  } catch (err) {
    console.error(err);
    res.send('Database Error');
  }
});

// ----------------------------------------
// Start Server
// ----------------------------------------
if (require.main === module) {
  app.listen(port, () => {
    console.log(`Moon Ground running at http://localhost:${port}`);
  });
}

module.exports = app;
