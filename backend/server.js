require('dotenv').config();
const express = require('express');
const cors = require('cors');
const multer = require('multer');
const path = require('path');
const fs = require('fs');
const db = require('./db'); // Imports your database connection from db.js
const {
  authLimiter,
  sanitizeBodyStrings,
  requireJsonBody
} = require('./middleware/middleware'); // Imports backend/middleware/middleware.js[cite: 4]

const app = express();
app.use(cors());

// Payload limits for standard JSON requests
app.use(express.json({ limit: '50mb' }));
app.use(express.urlencoded({ limit: '50mb', extended: true }));

// Global security middleware (skip empty-body check for multipart uploads)
app.use((req, res, next) => {
  if (req.is('application/json')) {
    return requireJsonBody(req, res, next);
  }
  next();
});
app.use(sanitizeBodyStrings);

const XENDIT_SECRET_KEY = process.env.XENDIT_SECRET_KEY || '';
const FRONTEND_URL = process.env.FRONTEND_URL || 'http://localhost:4200';

// 1. Ensure 'uploads' directory exists automatically on startup
const uploadDir = path.join(__dirname, 'uploads');
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir);
}

// 2. Make the 'uploads' folder publicly accessible via URL (e.g., http://localhost:5000/uploads/filename.jpg)
app.use('/uploads', express.static(uploadDir));

// 3. Configure Multer disk storage engine
const storage = multer.diskStorage({
  destination: (req, file, cb) => {
    cb(null, 'uploads/');
  },
  filename: (req, file, cb) => {
    const uniqueName = Date.now() + '-' + file.originalname.replace(/\s+/g, '_');
    cb(null, uniqueName);
  }
});

const upload = multer({ storage: storage });

// Helper: Deduct ordered item quantities from menu_items.stock safely
function deductMenuStockForOrder(items) {
  if (!Array.isArray(items) || items.length === 0) return;

  for (const item of items) {
    const qty = Math.max(0, Number(item.quantity ?? item.qty ?? 1) || 0);
    if (qty <= 0) continue;

    if (item.id !== undefined && item.id !== null && String(item.id).trim() !== '') {
      db.query(
        'UPDATE menu_items SET stock = GREATEST(0, stock - ?) WHERE id = ?',
        [qty, item.id],
        (err) => {
          if (err) {
            console.error('Error deducting stock by menu item id:', err);
          }
        }
      );
    } else if (item.name) {
      db.query(
        'UPDATE menu_items SET stock = GREATEST(0, stock - ?) WHERE LOWER(TRIM(name)) = LOWER(TRIM(?))',
        [qty, String(item.name)],
        (err) => {
          if (err) {
            console.error('Error deducting stock by menu item name:', err);
          }
        }
      );
    }
  }
}

// Helper: Check Xendit for unpaid cashless orders (gcash, maya, card) and mark PAID in MySQL if settled
async function checkAndSyncXenditForPassCode(passCode) {
  const cleanCode = String(passCode || '').trim();
  if (!XENDIT_SECRET_KEY || !cleanCode) return false;

  const basicAuth = Buffer.from(`${XENDIT_SECRET_KEY}:`).toString('base64');
  const url = `https://api.xendit.co/v2/invoices?external_id=${encodeURIComponent(cleanCode)}`;

  const xenditResponse = await fetch(url, {
    method: 'GET',
    headers: {
      'Authorization': `Basic ${basicAuth}`
    }
  });

  if (!xenditResponse.ok) {
    return false;
  }

  const invoices = await xenditResponse.json();
  if (!Array.isArray(invoices) || invoices.length === 0) {
    return false;
  }

  const paidInvoice = invoices.find(
    inv =>
      String(inv?.external_id || '').trim() === cleanCode &&
      (inv?.status === 'PAID' || inv?.status === 'SETTLED')
  );

  if (!paidInvoice) {
    return false;
  }

  await new Promise((resolve) => {
    db.query(
      'UPDATE orders SET payment_status = ?, payment_reference = ?, order_status = ? WHERE pass_code = ?',
      ['PAID', paidInvoice.id, 'Paid • Cooking Now', cleanCode],
      (dbErr) => {
        if (dbErr) {
          console.error('Error updating order PAID from Xendit sync:', dbErr);
        }
        resolve();
      }
    );
  });

  return true;
}

async function syncUnpaidCashlessOrders(rows) {
  if (!XENDIT_SECRET_KEY || !Array.isArray(rows) || rows.length === 0) {
    return rows;
  }

  const onlineMethods = ['gcash', 'maya', 'card', 'xendit'];
  const candidates = rows
    .filter((r) => {
      const method = String(r.payment_method || '').toLowerCase().trim();
      const payStatus = String(r.payment_status || '').toUpperCase().trim();
      return onlineMethods.includes(method) && payStatus !== 'PAID' && payStatus !== 'SETTLED' && r.pass_code;
    })
    .slice(0, 10);

  if (candidates.length === 0) {
    return rows;
  }

  let anyPaid = false;
  for (const row of candidates) {
    try {
      const paid = await checkAndSyncXenditForPassCode(row.pass_code);
      if (paid) {
        row.payment_status = 'PAID';
        row.order_status = 'Paid • Cooking Now';
        anyPaid = true;
      }
    } catch (err) {
      console.error(`Xendit sync error for ${row.pass_code}:`, err);
    }
  }

  if (!anyPaid) {
    return rows;
  }

  return rows.map((r) => {
    if (String(r.payment_status || '').toUpperCase().trim() === 'PAID') {
      return {
        ...r,
        payment_status: 'PAID',
        order_status:
          r.order_status && !String(r.order_status).toLowerCase().includes('awaiting')
            ? r.order_status
            : 'Paid • Cooking Now'
      };
    }
    return r;
  });
}

// ==========================================
// AUTHENTICATION & LOGIN/SIGN-UP ROUTE
// ==========================================
app.post('/api/login', authLimiter, (req, res) => {
  const { username, email, password } = req.body;

  const checkQuery = 'SELECT * FROM users WHERE username = ? OR email = ?';

  db.query(checkQuery, [username, email], (err, results) => {
    if (err) {
      console.error('Database authentication error:', err);
      return res.status(500).json({ success: false, message: 'Server database error' });
    }

    // --- CASE A: USER EXISTS (LOG IN) ---
    if (results.length > 0) {
      const user = results[0];

      if (password !== user.password) {
        return res.status(401).json({
          success: false,
          message: 'Incorrect password. Please try again.'
        });
      }

      return res.json({
        success: true,
        message: 'Login successful!',
        user: {
          id: user.id,
          name: user.username,
          email: user.email,
          role: user.role
        }
      });
    }

    // --- CASE B: USER DOES NOT EXIST (AUTO SIGN UP) ---
    const insertQuery = 'INSERT INTO users (username, email, password, role) VALUES (?, ?, ?, ?)';

    db.query(insertQuery, [username, email, password, 'customer'], (insertErr, insertResult) => {
      if (insertErr) {
        console.error('Error auto-registering user:', insertErr);
        return res.status(500).json({ success: false, message: 'Failed to create new account.' });
      }

      const newUser = {
        id: insertResult.insertId,
        name: username,
        email: email,
        role: 'customer'
      };

      return res.status(201).json({
        success: true,
        message: 'Account created successfully!',
        user: newUser
      });
    });
  });
});

// Change Password route
app.post('/api/change-password', authLimiter, (req, res) => {
  const email = String(req.body.email || '').toLowerCase().trim();
  const currentPassword = String(req.body.currentPassword || '');
  const newPassword = String(req.body.newPassword || '');

  if (!email || !currentPassword || !newPassword) {
    return res.status(400).json({
      success: false,
      message: 'Email, current password, and new password are required.'
    });
  }

  if (newPassword.length < 6) {
    return res.status(400).json({
      success: false,
      message: 'New password must be at least 6 characters.'
    });
  }

  db.query('SELECT id, password FROM users WHERE LOWER(email) = ?', [email], (err, results) => {
    if (err) {
      console.error('Error finding user for password change:', err);
      return res.status(500).json({ success: false, message: 'Server database error.' });
    }

    if (results.length === 0) {
      return res.status(404).json({ success: false, message: 'Account not found for that email.' });
    }

    const user = results[0];
    if (currentPassword !== user.password) {
      return res.status(401).json({ success: false, message: 'Current password is incorrect.' });
    }

    db.query('UPDATE users SET password = ? WHERE id = ?', [newPassword, user.id], (updateErr) => {
      if (updateErr) {
        console.error('Error updating user password:', updateErr);
        return res.status(500).json({ success: false, message: 'Failed to update password.' });
      }

      return res.json({ success: true, message: 'Password updated successfully.' });
    });
  });
});

// ==========================================
// MENU & CATALOG ROUTES
// ==========================================

// 4. Get all menu items from MySQL
app.get('/api/menu', (req, res) => {
  const query = 'SELECT * FROM menu_items';
  db.query(query, (err, results) => {
    if (err) {
      console.error('Error fetching menu items:', err);
      res.status(500).json({ error: err.message });
    } else {
      res.json(results);
    }
  });
});

// 5. Database connection test route
app.get('/api/test-db', (req, res) => {
  db.query('SELECT 1', (err) => {
    if (err) {
      res.status(500).json({ status: 'error', message: 'Database query failed', error: err });
    } else {
      res.json({ status: 'success', message: 'MySQL Database is connected and responding!' });
    }
  });
});

// 6. POST: Add a new menu item with file upload (using multer middleware)
app.post('/api/menu', upload.single('image'), (req, res) => {
  const { name, category, price, stock, description } = req.body;
  const image_url = req.file ? `http://localhost:5000/uploads/${req.file.filename}` : '';

  const query = 'INSERT INTO menu_items (name, category, price, image_url, stock, description) VALUES (?, ?, ?, ?, ?, ?)';

  db.query(query, [name, category, price, image_url, stock || 50, description || ''], (err, results) => {
    if (err) {
      console.error('Error adding menu item:', err);
      res.status(500).json({ error: err.message });
    } else {
      res.json({ message: 'Menu item added successfully!', id: results.insertId });
    }
  });
});

// 7. PUT: Update an existing menu item (supports uploading a new file or keeping the existing one)
app.put('/api/menu/:id', upload.single('image'), (req, res) => {
  const { id } = req.params;
  const { name, category, price, stock, description, existing_image_url } = req.body;

  const image_url = req.file
    ? `http://localhost:5000/uploads/${req.file.filename}`
    : (existing_image_url || '');

  const query = 'UPDATE menu_items SET name = ?, category = ?, price = ?, image_url = ?, stock = ?, description = ? WHERE id = ?';

  db.query(query, [name, category, price, image_url, stock || 50, description || '', id], (err, results) => {
    if (err) {
      console.error('Error updating menu item:', err);
      res.status(500).json({ error: err.message });
    } else {
      res.json({ message: 'Menu item updated successfully!' });
    }
  });
});

// 7b. PATCH: Update stock quantity for a single menu item
app.patch('/api/menu/:id/stock', (req, res) => {
  const { id } = req.params;
  const nextStock = Math.max(0, Math.floor(Number(req.body.stock)));

  if (Number.isNaN(nextStock)) {
    return res.status(400).json({ success: false, message: 'Invalid stock value' });
  }

  db.query('UPDATE menu_items SET stock = ? WHERE id = ?', [nextStock, id], (err, results) => {
    if (err) {
      console.error('Error updating menu stock:', err);
      return res.status(500).json({ success: false, message: 'Failed to update stock', error: err.message });
    }
    if (results.affectedRows === 0) {
      return res.status(404).json({ success: false, message: 'Menu item not found' });
    }
    return res.json({ success: true, id: Number(id), stock: nextStock });
  });
});

// 8. DELETE: Remove an existing menu item by ID
app.delete('/api/menu/:id', (req, res) => {
  const { id } = req.params;
  const query = 'DELETE FROM menu_items WHERE id = ?';

  db.query(query, [id], (err, results) => {
    if (err) {
      console.error('Error deleting menu item:', err);
      res.status(500).json({ error: err.message });
    } else if (results.affectedRows === 0) {
      res.status(404).json({ error: 'Menu item not found in database' });
    } else {
      res.json({ message: 'Menu item successfully deleted from database' });
    }
  });
});

// ==========================================
// XENDIT ONLINE PAYMENT ROUTES
// ==========================================

// Create a Xendit Invoice for a customer or over-the-counter order
app.post('/api/payments/xendit/create-invoice', async (req, res) => {
  try {
    if (!XENDIT_SECRET_KEY) {
      return res.status(500).json({
        success: false,
        message: 'XENDIT_SECRET_KEY is not configured in backend .env'
      });
    }

    const {
      passCode,
      externalId,
      amount,
      customerEmail,
      customerName,
      paymentMethod,
      description,
      returnPath
    } = req.body;
    const referenceCode = String(passCode || externalId || '').trim();
    const numericAmount = Number(amount);

    if (!referenceCode || Number.isNaN(numericAmount) || numericAmount <= 0) {
      return res.status(400).json({
        success: false,
        message: 'Valid passCode/externalId and positive amount are required'
      });
    }

    const baseFrontendUrl = String(FRONTEND_URL || 'http://localhost:4200').replace(/\/+$/, '');
    const safePath =
      typeof returnPath === 'string' && returnPath.startsWith('/') && !returnPath.startsWith('//')
        ? returnPath
        : '/menu';
    const separator = safePath.includes('?') ? '&' : '?';

    const successRedirectUrl = `${baseFrontendUrl}${safePath}${separator}xendit_status=paid&passCode=${encodeURIComponent(referenceCode)}`;
    const failureRedirectUrl = `${baseFrontendUrl}${safePath}${separator}xendit_status=failed&passCode=${encodeURIComponent(referenceCode)}`;

    console.log('Creating Xendit invoice with success_redirect_url:', successRedirectUrl);

    const basicAuth = Buffer.from(`${XENDIT_SECRET_KEY}:`).toString('base64');

    const payload = {
      external_id: referenceCode,
      amount: numericAmount,
      currency: 'PHP',
      description: description || `Mr. Hungry Kitchen Order ${referenceCode}`,
      payer_email: customerEmail || 'guest@mrhungrykitchen.local',
      customer: {
        given_names: customerName || 'Guest Customer',
        email: customerEmail || 'guest@mrhungrykitchen.local'
      },
      success_redirect_url: successRedirectUrl,
      failure_redirect_url: failureRedirectUrl
    };

    if (paymentMethod === 'gcash') {
      payload.payment_methods = ['GCASH'];
    } else if (paymentMethod === 'maya') {
      payload.payment_methods = ['PAYMAYA'];
    } else if (paymentMethod === 'card') {
      payload.payment_methods = ['CREDIT_CARD'];
    }

    const xenditResponse = await fetch('https://api.xendit.co/v2/invoices', {
      method: 'POST',
      headers: {
        'Authorization': `Basic ${basicAuth}`,
        'Content-Type': 'application/json'
      },
      body: JSON.stringify(payload)
    });

    const data = await xenditResponse.json();

    if (!xenditResponse.ok) {
      console.error('Xendit create invoice error:', data);
      return res.status(xenditResponse.status).json({
        success: false,
        message: data?.message || 'Failed to create Xendit invoice',
        details: data
      });
    }

    return res.status(201).json({
      success: true,
      invoiceId: data.id,
      externalId: data.external_id,
      invoiceUrl: data.invoice_url,
      invoice_url: data.invoice_url,
      status: data.status
    });
  } catch (err) {
    console.error('Server error creating Xendit invoice:', err);
    return res.status(500).json({
      success: false,
      message: 'Unexpected error communicating with Xendit'
    });
  }
});

// Check Xendit Invoice status by invoiceId and mark order PAID in MySQL if settled
app.get('/api/payments/xendit/invoice/:invoiceId', async (req, res) => {
  try {
    if (!XENDIT_SECRET_KEY) {
      return res.status(500).json({
        success: false,
        message: 'XENDIT_SECRET_KEY is not configured in backend .env'
      });
    }

    const { invoiceId } = req.params;
    const basicAuth = Buffer.from(`${XENDIT_SECRET_KEY}:`).toString('base64');

    const xenditResponse = await fetch(`https://api.xendit.co/v2/invoices/${encodeURIComponent(invoiceId)}`, {
      method: 'GET',
      headers: {
        'Authorization': `Basic ${basicAuth}`
      }
    });

    const data = await xenditResponse.json();

    if (!xenditResponse.ok) {
      return res.status(xenditResponse.status).json({
        success: false,
        message: data?.message || 'Failed to fetch Xendit invoice'
      });
    }

    const isPaid = data.status === 'PAID' || data.status === 'SETTLED';
    if (isPaid && data.external_id) {
      db.query(
        'UPDATE orders SET payment_status = ?, payment_reference = ?, order_status = ? WHERE pass_code = ?',
        ['PAID', data.id, 'Paid • Cooking Now', data.external_id],
        (dbErr) => {
          if (dbErr) {
            console.error('Error marking order paid from Xendit invoice check:', dbErr);
          }
        }
      );
    }

    return res.json({
      success: true,
      invoiceId: data.id,
      externalId: data.external_id,
      status: data.status,
      paid: isPaid
    });
  } catch (err) {
    console.error('Error checking Xendit invoice:', err);
    return res.status(500).json({
      success: false,
      message: 'Failed to check Xendit invoice status'
    });
  }
});

// Sync Xendit payment status by order passCode (external_id)
app.post('/api/payments/xendit/sync-by-pass/:passCode', async (req, res) => {
  try {
    const { passCode } = req.params;
    const paid = await checkAndSyncXenditForPassCode(passCode);
    return res.json({
      success: true,
      passCode,
      paid
    });
  } catch (err) {
    console.error('Error syncing Xendit invoice by passCode:', err);
    return res.status(500).json({
      success: false,
      message: 'Failed to sync Xendit invoice by passCode'
    });
  }
});

// ==========================================
// ORDERS & QR PASS ROUTES
// ==========================================

// 9. POST: Create a new order / QR pass from customer menu or counter kiosk
app.post('/api/orders', (req, res) => {
  const {
    passCode,
    queueNumber,
    customerId,
    customerEmail,
    customerName,
    items,
    total,
    paymentMethod,
    paymentStatus,
    paymentReference,
    orderStatus,
    estimatedPickupMinutes
  } = req.body;

  if (!passCode || !queueNumber || !Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ success: false, message: 'Invalid order payload' });
  }

  const parsedCustomerId =
    customerId !== undefined && customerId !== null && String(customerId).trim() !== ''
      ? Number(customerId)
      : null;
  const cleanCustomerId =
    parsedCustomerId !== null && !Number.isNaN(parsedCustomerId) ? parsedCustomerId : null;

  const cleanCustomerEmail = customerEmail
    ? String(customerEmail).toLowerCase().trim()
    : null;

  const normalizedPaymentStatus = paymentStatus === 'PAID' ? 'PAID' : 'UNPAID';
  const resolvedOrderStatus =
    orderStatus ||
    (normalizedPaymentStatus === 'PAID' ? 'Paid • Cooking Now' : 'Awaiting Counter Payment');
  const pickupMins =
    typeof estimatedPickupMinutes === 'number'
      ? estimatedPickupMinutes
      : (normalizedPaymentStatus === 'PAID' ? 12 : 0);

  const query = `
    INSERT INTO orders (
      pass_code,
      queue_number,
      customer_id,
      customer_email,
      customer_name,
      items_json,
      total,
      payment_method,
      payment_status,
      payment_reference,
      order_status,
      estimated_pickup_minutes
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `;

  const params = [
    passCode,
    queueNumber,
    cleanCustomerId,
    cleanCustomerEmail,
    customerName || 'Guest',
    JSON.stringify(items),
    Number(total) || 0,
    paymentMethod || 'cash',
    normalizedPaymentStatus,
    paymentReference || null,
    resolvedOrderStatus,
    pickupMins
  ];

  db.query(query, params, (err, result) => {
    if (err) {
      console.error('Error creating order:', err);
      return res.status(500).json({ success: false, message: 'Failed to save order', error: err.message });
    }

    // Automatically deduct ordered quantities from menu_items.stock
    deductMenuStockForOrder(items);

    return res.status(201).json({
      success: true,
      id: result.insertId,
      passCode,
      queueNumber,
      paymentStatus: normalizedPaymentStatus,
      orderStatus: resolvedOrderStatus,
      estimatedPickupMinutes: pickupMins
    });
  });
});

// 10. GET: Fetch orders (Staff/Admin see all; customers only see their own orders)
app.get('/api/orders', (req, res) => {
  const { passCode, customerId, customerEmail, customerName, role } = req.query;
  const normalizedRole = String(role || '').toLowerCase().trim();

  let query = 'SELECT * FROM orders';
  const params = [];

  if (passCode) {
    query += ' WHERE pass_code = ? OR queue_number = ?';
    params.push(String(passCode).trim(), String(passCode).trim());
  } else if (normalizedRole === 'admin' || normalizedRole === 'staff') {
    // Full order list for Admin & Staff
  } else {
    const parsedId =
      customerId !== undefined && customerId !== null && String(customerId).trim() !== ''
        ? Number(customerId)
        : null;
    const validId = parsedId !== null && !Number.isNaN(parsedId) ? parsedId : null;
    const cleanEmail = customerEmail ? String(customerEmail).toLowerCase().trim() : '';
    const cleanName = customerName ? String(customerName).toLowerCase().trim() : '';

    if (validId === null && !cleanEmail && !cleanName) {
      return res.json([]);
    }

    const conditions = [];
    if (validId !== null) {
      conditions.push('customer_id = ?');
      params.push(validId);
    }
    if (cleanEmail) {
      conditions.push('LOWER(customer_email) = ?');
      params.push(cleanEmail);
    }
    if (cleanName) {
      conditions.push('LOWER(customer_name) = ?');
      params.push(cleanName);
    }

    query += ` WHERE ${conditions.join(' OR ')}`;
  }

  query += ' ORDER BY id DESC';

  db.query(query, params, async (err, rows) => {
    if (err) {
      console.error('Error fetching orders:', err);
      return res.status(500).json({ error: err.message });
    }

    const syncedRows = await syncUnpaidCashlessOrders(rows);

    const formatted = syncedRows.map(row => {
      let parsedItems = [];
      try {
        parsedItems = typeof row.items_json === 'string' ? JSON.parse(row.items_json) : (row.items_json || []);
      } catch {
        parsedItems = [];
      }
      return {
        ...row,
        items: parsedItems
      };
    });

    res.json(formatted);
  });
});

// 11. PATCH: Update payment_status or order_status when Staff/Admin scans/processes an order
app.patch('/api/orders/:passCode', (req, res) => {
  const { passCode } = req.params;
  const { payment_status, order_status, estimated_pickup_minutes } = req.body;

  const updates = [];
  const params = [];

  if (payment_status) {
    updates.push('payment_status = ?');
    params.push(payment_status);
  }
  if (order_status) {
    updates.push('order_status = ?');
    params.push(order_status);
  }
  if (typeof estimated_pickup_minutes === 'number') {
    updates.push('estimated_pickup_minutes = ?');
    params.push(estimated_pickup_minutes);
  }

  if (updates.length === 0) {
    return res.status(400).json({ success: false, message: 'No fields to update' });
  }

  params.push(passCode);
  const query = `UPDATE orders SET ${updates.join(', ')} WHERE pass_code = ?`;

  db.query(query, params, (err, result) => {
    if (err) {
      console.error('Error updating order:', err);
      return res.status(500).json({ success: false, message: 'Failed to update order', error: err.message });
    }
    if (result.affectedRows === 0) {
      return res.status(404).json({ success: false, message: 'Order pass not found' });
    }
    res.json({ success: true, message: 'Order updated' });
  });
});

// ==========================================
// USER & ROLE MANAGEMENT ROUTES (ADMIN)
// ==========================================

// 12. GET: Fetch all users for Admin "Customer Accounts" tab
app.get('/api/users', (req, res) => {
  const query = 'SELECT id, username, email, role FROM users ORDER BY id ASC';

  db.query(query, (err, rows) => {
    if (err) {
      console.error('Error fetching users:', err);
      return res.status(500).json({ error: err.message });
    }

    const formatted = rows.map(u => ({
      id: u.id,
      name: u.username,
      email: u.email,
      role: String(u.role || 'customer').toLowerCase(),
      status: 'Active'
    }));

    res.json(formatted);
  });
});

// 13. PATCH: Update a user's role in MySQL ('customer' | 'staff' | 'admin')
app.patch('/api/users/:id/role', (req, res) => {
  const { id } = req.params;
  const normalizedRole = String(req.body.role || '').toLowerCase().trim();
  const allowedRoles = ['customer', 'staff', 'admin'];

  if (!allowedRoles.includes(normalizedRole)) {
    return res.status(400).json({ success: false, message: 'Invalid role specified' });
  }

  const query = 'UPDATE users SET role = ? WHERE id = ?';

  db.query(query, [normalizedRole, id], (err, result) => {
    if (err) {
      console.error('Error updating user role:', err);
      return res.status(500).json({ success: false, message: 'Failed to update role', error: err.message });
    }

    if (result.affectedRows === 0) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    res.json({ success: true, message: 'Role updated', id: Number(id), role: normalizedRole });
  });
});

const PORT = process.env.PORT || 5000;
app.listen(PORT, () => {
  console.log(`Backend server running on port ${PORT}`);
});