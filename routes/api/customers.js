const express = require('express');
const router = express.Router();
const db = require('../../database');
const logger = require('../../src/utils/logger');
const socketServer = require('../../src/socket/socketServer');
const AuditService = require('../../src/services/AuditService');
const RegionService = require('../../src/services/RegionService');
const GeocodeService = require('../../src/services/GeocodeService');
const CustomerClosureService = require('../../src/services/CustomerClosureService');
const DebtLedgerService = require('../../src/services/debt/DebtLedgerService');
const PreOrderSQL = require('../../src/services/PreOrderSQL');
const emitCustomer = (customer) => { try { if (socketServer) socketServer.emitCustomerUpdated(customer); } catch (_) {} };
const emitKeg = () => { try { if (socketServer) socketServer.emitKegUpdated(); } catch (_) {} };

// Lazy load SalesStaffService to avoid circular require
let _salesStaffService = null;
function getSalesStaffService() {
  if (!_salesStaffService) {
    _salesStaffService = require('../../src/services/salesStaff');
  }
  return _salesStaffService;
}

// Sanitize input to prevent XSS — encode HTML entities
function sanitizeInput(input) {
  if (typeof input === 'string') {
    return input
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#x27;')
      .trim();
  }
  return input;
}

// Validate ID parameter
function validateId(id) {
  const parsed = parseInt(id);
  if (isNaN(parsed) || parsed <= 0) {
    return null;
  }
  return parsed;
}

// GET /api/customers
router.get('/', (req, res) => {
  try {
    const currentYear = new Date().getFullYear();
    const currentMonth = new Date().getMonth() + 1;
    const currentMonthStr = currentMonth.toString().padStart(2, '0');

    // Pagination: ?page=1&limit=5 (default 5 per page)
    const page = Math.max(1, parseInt(req.query.page) || 1);
    const limit = Math.min(100, Math.max(1, parseInt(req.query.limit) || 5));
    const offset = (page - 1) * limit;

    // PERFORMANCE: ?fields=id,name,phone reduces payload ~75% for list views
    const { fields } = req.query;
    let customerFields = 'c.*';
    if (fields) {
      const requestedFields = fields.split(',').map(f => f.trim()).filter(Boolean);
      const allowed = ['id','name','phone','address','debt','deposit','keg_balance','lat','lng','last_order_date','archived','monthly_expected','exclude_expected','horizontal_fridge','vertical_fridge','note','updated_at','region_id'];
      const valid = requestedFields.filter(f => allowed.includes(f));
      if (valid.length > 0) customerFields = 'c.' + valid.join(', c.');
    }

    // Lọc theo khu vực kinh doanh (?regionId=)
    const regionId = req.query.regionId ? parseInt(req.query.regionId, 10) : null;
    let regionClause = '';
    const regionParams = [];
    if (regionId) {
      regionClause = ' AND c.region_id = ?';
      regionParams.push(regionId);
    }

    // Count total (for pagination)
    const totalResult = db.prepare(`
      SELECT COUNT(*) as total
      FROM customers c
      WHERE c.archived = 0${regionClause}
    `).get(...regionParams);
    const total = totalResult.total;
    const totalPages = Math.ceil(total / limit);

    const customers = db.prepare(`
      SELECT ${customerFields}, r.name as region_name, r.code as region_code,
             COALESCE(cm.monthly_kegs, 0) as monthly_liters
      FROM customers c
      LEFT JOIN business_regions r ON r.id = c.region_id
      LEFT JOIN (
        SELECT customer_id, COALESCE(SUM(si.quantity), 0) as monthly_kegs
        FROM sales s
        JOIN sale_items si ON si.sale_id = s.id
        JOIN products p ON p.id = si.product_id
        WHERE s.type = 'sale' AND s.archived = 0
          AND strftime('%Y', s.date) = ? AND strftime('%m', s.date) = ?
          AND si.price > 0 AND p.type = 'keg'
          AND ${PreOrderSQL.COUNTED_FILTER}
        GROUP BY customer_id
      ) cm ON cm.customer_id = c.id
      WHERE c.archived = 0${regionClause}
      ORDER BY c.name
      LIMIT ? OFFSET ?
    `).all(currentYear.toString(), currentMonthStr, ...regionParams, limit, offset);

    // If page > 1 and no results, return empty array (not an error)
    res.json({ customers, total, page, totalPages, limit });
  } catch (err) {
    logger.error('Error fetching customers', { error: err.message });
    res.status(500).json({ error: 'Lỗi khi lấy danh sách khách hàng' });
  }
});

  // GET /api/customer-alerts - Khách dưới mức kỳ vọng bình/tháng// (đặt TRƯỚC /:id để không bị shadow bởi route tham số)
router.get('/alerts', (req, res) => {
  const now = new Date();
  const year = now.getFullYear();
  const month = String(now.getMonth() + 1).padStart(2, '0');
  const monthStartStr = `${year}-${month}-01`;

  const monthlyExpectedSetting = db.prepare("SELECT value FROM settings WHERE key = 'monthly_expected'").get();
  const monthlyExpected = monthlyExpectedSetting ? parseFloat(monthlyExpectedSetting.value) : 300;
  const daysElapsed = now.getDate();
  const daysInMonth = new Date(year, now.getMonth() + 1, 0).getDate();
  const expectedUnits = monthlyExpected * daysElapsed / daysInMonth;

  const alerts = db.prepare(`
    SELECT c.id, c.name, c.phone, c.last_order_date,
      COALESCE(mc.monthly_qty, 0) as monthly_qty,
      ROUND(?) - COALESCE(mc.monthly_qty, 0) as shortfall
    FROM customers c
    LEFT JOIN (
      SELECT s.customer_id, SUM(si.quantity) as monthly_qty
      FROM sales s
      JOIN sale_items si ON si.sale_id = s.id
      WHERE s.type = 'sale' AND s.date >= ?
        AND ${PreOrderSQL.COUNTED_FILTER}
      GROUP BY s.customer_id
    ) mc ON mc.customer_id = c.id
    WHERE c.archived = 0
    AND (c.exclude_expected IS NULL OR c.exclude_expected = 0)
    AND ${PreOrderSQL.newShopExcludeFilter('c', monthStartStr)}
    AND ROUND(?) - COALESCE(mc.monthly_qty, 0) > 0
    ORDER BY shortfall DESC
    LIMIT 10
  `).all(expectedUnits, monthStartStr, monthStartStr, expectedUnits);

  res.json(alerts);
});

// GET /api/customers/:id
router.get('/:id', (req, res) => {
  try {
    const id = validateId(req.params.id);
    if (!id) {
      return res.status(400).json({ error: 'ID không hợp lệ' });
    }
    const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(id);
    if (!customer) return res.status(404).json({ error: 'Không tìm thấy khách hàng' });

    // Tinh last_sale_days_ago (dùng giờ Việt Nam UTC+7)
    // Ngày mua gần nhất — dùng NGÀY GIAO THỰC (không phải `sales.date`,
    // với đơn đặt trước `date` là ngày giao TƯƠNG LAI).
    const lastSale = db.prepare(`
      SELECT ${PreOrderSQL.DELIVERY_DATE_EXPR_NO_ALIAS} AS delivery_date,
             (CAST(strftime('%s', datetime('now', '+7 hours')) AS INTEGER) -
              CAST(strftime('%s', ${PreOrderSQL.DELIVERY_DATE_EXPR_NO_ALIAS}) AS INTEGER)) / 86400 as days_ago
      FROM sales
      WHERE customer_id = ? AND archived = 0 AND type = 'sale'
        AND ${PreOrderSQL.COUNTED_FILTER_NO_ALIAS}
        AND ${PreOrderSQL.NOT_FUTURE_FILTER_NO_ALIAS}
      ORDER BY delivery_date DESC LIMIT 1
    `).get(id, db.getVietnamDateStr());
    customer.last_sale_days_ago = lastSale ? lastSale.days_ago : null;
    customer.last_sale_date = lastSale ? lastSale.delivery_date : null;

    // Công nợ theo SỔ CÔNG NỢ (ledger) — nguồn sự thật duy nhất, KHỚP với
    // trang "Sổ công nợ" và KPI "Công nợ hiện tại".
    // `customers.debt` chỉ là MIRROR → có thể lệch với ledger.
    customer.debt = DebtLedgerService.computeBalance(id);

    // PERFORMANCE: ?fields= for single customer detail
    const { fields } = req.query;
    if (fields) {
      const requestedFields = fields.split(',').map(f => f.trim()).filter(Boolean);
      const allowed = ['id','name','phone','address','debt','deposit','keg_balance','lat','lng','last_order_date','archived','monthly_expected','exclude_expected','horizontal_fridge','vertical_fridge','note','updated_at','region_id','debt_code'];
      const valid = requestedFields.filter(f => allowed.includes(f));
      if (valid.length > 0) {
        return res.json(valid.reduce((obj, f) => { obj[f] = customer[f]; return obj; }, {}));
      }
    }

    // Khu vực kinh doanh (tên + tài xế phụ trách) — khách cũ chưa có → null
    customer.region = null;
    if (customer.region_id) {
      const region = RegionService.getRegionById(customer.region_id);
      if (region) {
        const driver = RegionService.getActiveDriver(region.id);
        customer.region = {
          id: region.id,
          name: region.name,
          code: region.code,
          driverUsername: driver ? driver.username : null,
        };
      }
    }

    res.json(customer);
  } catch (err) {
    logger.error('Error fetching customer', { error: err.message });
    res.status(500).json({ error: 'Lỗi khi lấy thông tin khách hàng' });
  }
});

// POST /api/customers
router.post('/', (req, res) => {
  const { name, phone, deposit, prices, horizontal_fridge, vertical_fridge, sales_id, region_id, address, lat, lng } = req.body || {};
  const latVal = parseFloat(lat);
  const lngVal = parseFloat(lng);
  const latNum = Number.isFinite(latVal) && latVal >= -90 && latVal <= 90 ? latVal : null;
  const lngNum = Number.isFinite(lngVal) && lngVal >= -180 && lngVal <= 180 ? lngVal : null;
  const addressVal = address && String(address).trim() ? sanitizeInput(String(address)) : null;

  // Validate required fields
  if (!name || typeof name !== 'string' || name.trim() === '') {
    return res.status(400).json({ error: 'Tên khách hàng là bắt buộc' });
  }

  // Validate khu vực (nếu có) — region_id hợp lệ hoặc null
  const regionCheck = RegionService.validateRegionId(region_id);
  if (!regionCheck.ok) {
    return res.status(400).json({ error: regionCheck.error });
  }

  // Sanitize inputs
  const sanitizedName = sanitizeInput(name);
  const sanitizedPhone = phone ? sanitizeInput(phone) : null;

  try {
    const stmt = db.prepare('INSERT INTO customers (name, phone, deposit, keg_balance, horizontal_fridge, vertical_fridge, region_id, address, lat, lng) VALUES (?, ?, ?, 0, ?, ?, ?, ?, ?, ?)');
    const result = stmt.run(
      sanitizedName,
      sanitizedPhone,
      parseFloat(deposit) || 0,
      parseInt(horizontal_fridge) || 0,
      parseInt(vertical_fridge) || 0,
      regionCheck.regionId,
      addressVal,
      latNum,
      lngNum
    );
    const customerId = result.lastInsertRowid;

    // ── SEPAY: gán mã khách (KHxxxx) ngay khi tạo khách ────────────────
    // Mã khách được nhúng vào nội dung chuyển khoản trên QR → hệ thống tự
    // biết tiền của ai để gạch nợ. Không có mã → QR hoá đơn không gạch được.
    try {
      require('../../src/services/debt/DebtSepayService').ensureCustomerDebtCode(customerId);
    } catch (debtCodeErr) {
      logger.error('[CUSTOMER] Gán mã khách Sepay lỗi:', debtCodeErr.message);
    }

    // Assign devices (fridges) to the new customer
    const now = new Date().toISOString();
    const numHorizontal = parseInt(horizontal_fridge) || 0;
    const numVertical = parseInt(vertical_fridge) || 0;

    if (numHorizontal > 0) {
      const available = db.prepare(`SELECT id FROM devices WHERE type = 'horizontal' AND status = 'available' LIMIT ?`).all(numHorizontal);
      const assign = db.prepare(`UPDATE devices SET status = 'in_use', customer_id = ?, assigned_date = ? WHERE id = ?`);
      for (const device of available) {
        assign.run(customerId, now, device.id);
      }
    }
    if (numVertical > 0) {
      const available = db.prepare(`SELECT id FROM devices WHERE type = 'vertical' AND status = 'available' LIMIT ?`).all(numVertical);
      const assign = db.prepare(`UPDATE devices SET status = 'in_use', customer_id = ?, assigned_date = ? WHERE id = ?`);
      for (const device of available) {
        assign.run(customerId, now, device.id);
      }
    }

    // Save prices if provided
    // prices: { productId: price } or { productSlug: price } or both
    if (prices && typeof prices === 'object') {
      const insertPrice = db.prepare('INSERT OR REPLACE INTO prices (customer_id, product_id, product_slug, price) VALUES (?, ?, ?, ?)');
      for (const [key, price] of Object.entries(prices)) {
        if (!price || isNaN(parseFloat(price))) continue;

        // Check if key is numeric (product ID) or string (slug)
        const numKey = parseInt(key);
        let prodId = null;
        let prodSlug = null;

        if (!isNaN(numKey) && numKey > 0) {
          // Numeric key = product ID
          const product = db.prepare('SELECT slug FROM products WHERE id = ?').get(numKey);
          if (product) {
            prodId = numKey;
            prodSlug = product.slug;
          }
        } else {
          // String key = product slug
          const product = db.prepare('SELECT id, slug FROM products WHERE slug = ?').get(key);
          if (product) {
            prodId = product.id;
            prodSlug = product.slug;
          }
        }

        if (prodId) {
          insertPrice.run(customerId, prodId, prodSlug, parseFloat(price));
        }
      }
    } else {
      // Không truyền prices → tự động gán giá mặc định (products.sell_price) cho TẤT CẢ sản phẩm active
      // Dùng INSERT OR IGNORE để an toàn nếu đã có sẵn row.
      const products = db.prepare('SELECT id, slug, sell_price FROM products WHERE archived = 0').all();
      const insertDefaultPrice = db.prepare('INSERT OR IGNORE INTO prices (customer_id, product_id, product_slug, price) VALUES (?, ?, ?, ?)');
      const insertDefaults = db.transaction((rows) => {
        let count = 0;
        for (const p of rows) {
          const info = insertDefaultPrice.run(customerId, p.id, p.slug, p.sell_price || 0);
          if (info.changes > 0) count++;
        }
        return count;
      });
      const insertedDefaults = insertDefaults(products);
      logger.info('[Customers] Seeded default prices for new customer', { customerId, totalProducts: products.length, inserted: insertedDefaults });
    }

    // Gán sales cho khách hàng mới (nếu có)
    if (sales_id) {
      try {
        getSalesStaffService().assignCustomer(customerId, parseInt(sales_id));
      } catch (e) {
        logger.error('Sales assignment error:', e.message);
      }
    }

    const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(customerId);
    emitCustomer(customer);

    res.json({ id: customerId, name: sanitizedName, phone: sanitizedPhone, deposit: parseFloat(deposit) || 0, keg_balance: 0 });
  } catch (err) {
    logger.error('Error creating customer', { error: err.message });
    res.status(500).json({ error: 'Lỗi khi tạo khách hàng: ' + err.message });
  }
});

// PUT /api/customers/:id - Partial update (supports lat/lng only)
router.put('/:id', (req, res) => {
  const id = req.params.id;
  
  const existing = db.prepare('SELECT * FROM customers WHERE id = ?').get(id);
  if (!existing) {
    return res.status(404).json({ error: 'Không tìm thấy khách hàng' });
  }

  const { name, phone, deposit, lat, lng, keg_balance, debt, address, note, horizontal_fridge, vertical_fridge, exclude_expected, sales_id, region_id } = req.body;

  // Validate khu vực (nếu có) — region_id hợp lệ hoặc null
  let regionId = existing.region_id ?? null;
  if (region_id !== undefined) {
    const regionCheck = RegionService.validateRegionId(region_id);
    if (!regionCheck.ok) {
      return res.status(400).json({ error: regionCheck.error });
    }
    regionId = regionCheck.regionId;
  }

  // Keep existing values if not provided
  const updated = {
    name:             name             ?? existing.name,
    phone:            phone            ?? existing.phone,
    deposit:          deposit          ?? existing.deposit,
    lat:              lat              ?? existing.lat,
    lng:              lng              ?? existing.lng,
    keg_balance:      keg_balance      ?? existing.keg_balance,
    debt:             debt             ?? existing.debt,
    address:          address          ?? existing.address,
    note:             note             ?? existing.note,
    horizontal_fridge: horizontal_fridge ?? existing.horizontal_fridge,
    vertical_fridge:   vertical_fridge  ?? existing.vertical_fridge,
    exclude_expected:  exclude_expected !== undefined ? exclude_expected : existing.exclude_expected,
    region_id:        regionId,
  };

  // Calculate fridge difference
  const oldHorizontal = existing.horizontal_fridge || 0;
  const newHorizontal = updated.horizontal_fridge || 0;
  const oldVertical = existing.vertical_fridge || 0;
  const newVertical = updated.vertical_fridge || 0;

  const horizontalDiff = newHorizontal - oldHorizontal;
  const verticalDiff = newVertical - oldVertical;

  try {
    // Update customer info
    db.prepare(`
      UPDATE customers
      SET name = ?, phone = ?, deposit = ?, lat = ?, lng = ?, keg_balance = ?, debt = ?, address = ?, note = ?, horizontal_fridge = ?, vertical_fridge = ?, exclude_expected = ?, region_id = ?, updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(
      updated.name,
      updated.phone,
      updated.deposit,
      updated.lat,
      updated.lng,
      updated.keg_balance,
      updated.debt,
      updated.address,
      updated.note,
      updated.horizontal_fridge,
      updated.vertical_fridge,
      updated.exclude_expected,
      updated.region_id,
      id
    );

    // Update devices (fridges) - assign or release based on difference
    const now = new Date().toISOString();
    // Chuẩn bị sẵn câu lệnh UPDATE (tránh prepare lại trong vòng lặp).
    const assignDevice = db.prepare(
      "UPDATE devices SET status = 'in_use', customer_id = ?, assigned_date = ? WHERE id = ?"
    );
    const releaseDevice = db.prepare(
      "UPDATE devices SET status = 'available', customer_id = NULL, assigned_date = NULL WHERE id = ?"
    );
    
    // Handle horizontal fridge (tủ nằm)
    if (horizontalDiff > 0) {
      // Need to assign more devices: find available horizontal devices
      const availableDevices = db.prepare(`
        SELECT id FROM devices 
        WHERE type = 'horizontal' AND status = 'available' 
        LIMIT ?
      `).all(horizontalDiff);
      
      for (const device of availableDevices) {
        assignDevice.run(id, now, device.id);
      }
    } else if (horizontalDiff < 0) {
      // Release devices: find devices assigned to this customer
      const assignedDevices = db.prepare(`
        SELECT id FROM devices 
        WHERE type = 'horizontal' AND customer_id = ? AND status = 'in_use'
        LIMIT ?
      `).all(id, Math.abs(horizontalDiff));
      
      for (const device of assignedDevices) {
        releaseDevice.run(device.id);
      }
    }

    // Handle vertical fridge (tủ đứng)
    if (verticalDiff > 0) {
      const availableDevices = db.prepare(`
        SELECT id FROM devices 
        WHERE type = 'vertical' AND status = 'available' 
        LIMIT ?
      `).all(verticalDiff);
      
      for (const device of availableDevices) {
        assignDevice.run(id, now, device.id);
      }
    } else if (verticalDiff < 0) {
      const assignedDevices = db.prepare(`
        SELECT id FROM devices 
        WHERE type = 'vertical' AND customer_id = ? AND status = 'in_use'
        LIMIT ?
      `).all(id, Math.abs(verticalDiff));
      
      for (const device of assignedDevices) {
        releaseDevice.run(device.id);
      }
    }

    // Cập nhật sales phụ trách (nếu có)
    if (sales_id !== undefined) {
      try {
        const existingAssignment = db.prepare('SELECT id FROM customer_sales_assignments WHERE customer_id = ?').get(id);
        
        if (sales_id === null || sales_id === '' || sales_id === undefined) {
          // Xóa assignment nếu chọn "Không gán sales"
          if (existingAssignment) {
            db.prepare('DELETE FROM customer_sales_assignments WHERE customer_id = ?').run(id);
          }
        } else {
          const parsedSalesId = parseInt(sales_id);
          if (existingAssignment) {
            db.prepare('UPDATE customer_sales_assignments SET sales_id = ? WHERE customer_id = ?').run(parsedSalesId, id);
          } else {
            getSalesStaffService().assignCustomer(id, parsedSalesId);
          }
        }
      } catch (e) {
        logger.error('Sales assignment error:', e.message);
      }
    }

    const updatedCustomer = db.prepare('SELECT * FROM customers WHERE id = ?').get(id);
    emitCustomer(updatedCustomer);

    // ── TỰ ĐỘNG TRA ĐỊA CHỈ TỪ GPS ──────────────────────────────────────
    // Cập nhật tọa độ mà chưa có địa chỉ → tra ngược và tự điền.
    // Chạy nền, không chặn response.
    const hasAddress = updated.address && String(updated.address).trim();
    const coordsChanged =
      (updated.lat ?? null) !== (existing.lat ?? null) ||
      (updated.lng ?? null) !== (existing.lng ?? null);
    if (!hasAddress && coordsChanged) {
      GeocodeService.ensureCustomerAddress(db, id, { lat: updated.lat, lng: updated.lng })
        .then((geo) => {
          if (geo.filled) {
            const fresh = db.prepare('SELECT * FROM customers WHERE id = ?').get(id);
            emitCustomer(fresh);
          }
        })
        .catch(() => {});
    }

    // ── TÁI ĐIỀU PHỔ ĐƠN KHI KHÁCH ĐỔI KHU VỰC ─────────────────────────
    // Khách chuyển khu vực → đơn CHƯA hoàn tất của khách chuyển sang tài
    // xế phụ trách khu vực mới (hoặc bỏ gán nếu khu vực mới chưa có tài xế
    // → đơn về hàng đợi "chờ điều phố"). Đơn đã hoàn tất giữ nguyên lịch sử.
    const regionChanged = (existing.region_id ?? null) !== (updated.region_id ?? null);
    let redispatch = null;
    if (regionChanged) {
      try {
        redispatch = RegionService.redispatchCustomerSales(id, updated.region_id, {
          actor: req.user?.username || null,
          req,
        });
      } catch (e) {
        logger.error('[customers] redispatch sales error', { error: e.message });
      }
    }

    res.json({
      success: true,
      ...(redispatch
        ? {
            redispatch: {
              reassigned: redispatch.reassigned,
              unassigned: redispatch.unassigned,
              preserved: redispatch.preserved,
              driverUsername: redispatch.driverUsername,
            },
          }
        : {}),
    });
  } catch (err) {
    logger.error('Error updating customer', { error: err.message, stack: err.stack });
    res.status(500).json({ error: 'Lỗi cập nhật khách hàng: ' + err.message });
  }
});

// PUT /api/customers/:id/archive - Archive/unarchive a customer
router.put('/:id/archive', (req, res) => {
  const id = validateId(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'ID không hợp lệ' });
  }

  const existing = db.prepare('SELECT * FROM customers WHERE id = ?').get(id);
  if (!existing) {
    return res.status(404).json({ error: 'Không tìm thấy khách hàng' });
  }

  const willArchive = !existing.archived;
  const archived = willArchive ? 1 : 0;
  const { collectKegs } = req.body;

  let kegsToCollect = 0;
  let kegsLost = 0;

  try {
    if (willArchive && existing.keg_balance > 0) {
      const totalKegs = existing.keg_balance;
      kegsToCollect = (collectKegs !== undefined && collectKegs !== null)
        ? Math.min(Math.max(0, parseInt(collectKegs)), totalKegs)
        : totalKegs;
      kegsLost = totalKegs - kegsToCollect;

      // Get current stats BEFORE any updates
      const statsBefore = db.prepare('SELECT inventory, empty_collected, customer_holding, lost FROM keg_stats WHERE id = 1').get();
      const currentEmpty = statsBefore?.empty_collected || 0;
      const currentLost = statsBefore?.lost || 0;
      const currentHolding = statsBefore?.customer_holding || 0;

      if (kegsToCollect > 0) {
        db.prepare('UPDATE keg_stats SET empty_collected = ?, updated_at = CURRENT_TIMESTAMP WHERE id = 1')
          .run(currentEmpty + kegsToCollect);
      }

      if (kegsLost > 0) {
        db.prepare('UPDATE keg_stats SET lost = ?, updated_at = CURRENT_TIMESTAMP WHERE id = 1')
          .run(currentLost + kegsLost);
      }

      // Update customer_holding (customer keg_balance becomes 0)
      if (totalKegs > 0) {
        db.prepare('UPDATE keg_stats SET customer_holding = ?, updated_at = CURRENT_TIMESTAMP WHERE id = 1')
          .run(Math.max(0, currentHolding - totalKegs));
      }

      // Calculate AFTER values
      // inventory: không đổi (kegs đã ra khỏi kho từ trước)
      const inventoryAfter = statsBefore?.inventory || 0;
      const emptyAfter = currentEmpty + kegsToCollect;
      const holdingAfter = Math.max(0, currentHolding - totalKegs);
      const lostAfter = currentLost + kegsLost;

      // Log collect transaction
      AuditService.logKeg({
        type: 'collect',
        quantity: kegsToCollect,
        customerId: id,
        customerName: existing.name,
        inventoryAfter,
        emptyAfter,
        holdingAfter,
        lostAfter,
        note: `Thu vỏ khi lưu trữ khách (mất ${kegsLost})`,
        req,
      });

      if (kegsLost > 0) {
        // Log lost transaction with same AFTER values
        AuditService.logKeg({
          type: 'lost',
          quantity: kegsLost,
          customerId: id,
          customerName: existing.name,
          inventoryAfter,
          emptyAfter,
          holdingAfter,
          lostAfter,
          note: `Vỏ mất khi lưu trữ khách (${kegsLost} vỏ)`,
          req,
        });
      }

      logger.info(`[Customer Archive] ${existing.name}: total=${totalKegs}, collected=${kegsToCollect}, lost=${kegsLost}, holdingAfter=${holdingAfter}`);
    }

    if (willArchive) {
      db.prepare('UPDATE customers SET keg_balance = 0, archived = 1, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
        .run(id);
    } else {
      db.prepare('UPDATE customers SET archived = 0, updated_at = CURRENT_TIMESTAMP WHERE id = ?')
        .run(id);
    }

    const updated = db.prepare('SELECT * FROM customers WHERE id = ?').get(id);
emitCustomer(updated);
    emitKeg();

    res.json({
      success: true,
      archived,
      kegsCollected: willArchive ? kegsToCollect : 0,
      kegsLost: willArchive ? kegsLost : 0
    });
  } catch (err) {
    logger.error('Error archiving customer', { error: err.message, stack: err.stack });
    res.status(500).json({ error: 'Lỗi khi lưu trữ khách hàng' });
  }
});

// ═══════════════════════════════════════════════════════════════════════════
// CHỐT KHÁCH NGỪNG BÁN — thu hồi vỏ + hàng + hoàn cọc + chốt công nợ
// ═══════════════════════════════════════════════════════════════════════════

// GET /api/customers/:id/closure-preview — số liệu sơ bộ cho màn "Chốt khách"
router.get('/:id/closure-preview', (req, res) => {
  const id = validateId(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'ID không hợp lệ' });
  }

  try {
    const result = CustomerClosureService.preview(id);
    if (!result.success) {
      return res.status(404).json({ error: result.error });
    }
    res.json(result);
  } catch (err) {
    logger.error('Error loading closure preview', { error: err.message, stack: err.stack });
    res.status(500).json({ error: 'Lỗi tải dữ liệu chốt khách: ' + err.message });
  }
});

// POST /api/customers/:id/closure — thực hiện chốt khách
router.post('/:id/closure', (req, res) => {
  const id = validateId(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'ID không hợp lệ' });
  }

  const body = req.body || {};
  const kegsEmpty = parseInt(body.kegsEmpty, 10) || 0;
  const kegsFull = parseInt(body.kegsFull, 10) || 0;
  const kegsLost = parseInt(body.kegsLost, 10) || 0;
  const depositRefund = parseFloat(body.depositRefund) || 0;

  if (kegsEmpty < 0 || kegsFull < 0 || kegsLost < 0 || depositRefund < 0) {
    return res.status(400).json({ error: 'Số liệu không được âm' });
  }
  if (!Array.isArray(body.items)) {
    body.items = [];
  }
  if (!Array.isArray(body.fullKegs)) {
    body.fullKegs = [];
  }
  if (!Array.isArray(body.deviceIds)) {
    body.deviceIds = [];
  }

  try {
    const result = CustomerClosureService.close(id, {
      kegsEmpty,
      kegsFull,
      kegsLost,
      kegProductId: body.kegProductId,
      fullKegs: body.fullKegs,
      items: body.items,
      deviceIds: body.deviceIds,
      includeMissingDevices: body.includeMissingDevices,
      depositRefund,
      debtMode: body.debtMode,
      archive: body.archive,
      note: body.note,
    }, req);

    if (!result.success) {
      return res.status(400).json({ error: result.error });
    }

    const updated = db.prepare('SELECT * FROM customers WHERE id = ?').get(id);
    emitCustomer(updated);
    emitKeg();

    logger.info(`[Customer Closure] #${id} → ${result.result.closureNo}`);
    res.json({ success: true, ...result.result });
  } catch (err) {
    logger.error('Error closing customer', { error: err.message, stack: err.stack });
    res.status(500).json({ error: 'Lỗi khi chốt khách: ' + err.message });
  }
});

// GET /api/customers/:id/closures — lịch sử phiếu chốt
router.get('/:id/closures', (req, res) => {
  const id = validateId(req.params.id);
  if (!id) {
    return res.status(400).json({ error: 'ID không hợp lệ' });
  }

  try {
    const result = CustomerClosureService.listClosures(id, req.query.limit);
    if (!result.success) {
      return res.status(400).json({ error: result.error });
    }
    res.json(result);
  } catch (err) {
    logger.error('Error listing closures', { error: err.message });
    res.status(500).json({ error: 'Lỗi tải lịch sử chốt khách' });
  }
});

// DELETE /api/customers/:id
router.delete('/:id', (req, res) => {
  const id = req.params.id;

  // Xoá khách + dọn job thông báo mồ côi TRONG CÙNG transaction.
  // ⚠️ Job thông báo của khách đã xoá phải bị huỷ ngay, nếu không chúng nằm
  //    ở trạng thái 'queued' mãi mãi và chặn đầu hàng đợi lease (starvation).
  const tx = db.transaction(() => {
    db.prepare('DELETE FROM customers WHERE id = ?').run(id);
    db.prepare(
      `UPDATE debt_notification_jobs
          SET status = 'cancelled',
              last_error = 'Khách hàng không còn tồn tại',
              last_error_code = 'ORPHAN_CUSTOMER',
              locked_until = NULL,
              locked_by = NULL,
              updated_at = CURRENT_TIMESTAMP
        WHERE customer_id = ?
          AND status IN ('queued', 'retry', 'no_group')`
    ).run(id);
  });
  tx();

  emitCustomer({ id, deleted: true });
  res.json({ success: true });
});

// POST /api/customers/location - Cập nhật tọa độ
router.post('/location', (req, res) => {
  const { customerId, lat, lng, address } = req.body;

  if (!customerId || lat === undefined || lng === undefined) {
    return res.status(400).json({ error: 'Thiếu thông tin tọa độ' });
  }

  // Validate coordinates
  const latNum = parseFloat(lat);
  const lngNum = parseFloat(lng);
  if (isNaN(latNum) || isNaN(lngNum)) {
    return res.status(400).json({ error: 'Tọa độ không hợp lệ' });
  }

  try {
    let result;
    if (address) {
      result = db.prepare('UPDATE customers SET lat = ?, lng = ?, address = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(latNum, lngNum, address, customerId);
    } else {
      result = db.prepare('UPDATE customers SET lat = ?, lng = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(latNum, lngNum, customerId);
    }

    if (result.changes === 0) {
      return res.status(404).json({ error: 'Không tìm thấy khách hàng' });
    }

    const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(customerId);
    emitCustomer(customer);

    // ── TỰ ĐỘNG TRA ĐỊA CHỈ TỪ GPS ──────────────────────────────────────
    // Khách vừa có tọa độ nhưng chưa có địa chỉ → tra ngược (reverse geocode)
    // và tự điền địa chỉ. Chạy nền (không chặn response) vì gọi ra ngoài mất
    // ~1s; sau khi điền xong sẽ emit lại để UI/admin đồng bộ.
    if (!address) {
      GeocodeService.ensureCustomerAddress(db, customerId, { lat: latNum, lng: lngNum })
        .then((geo) => {
          if (geo.filled) {
            const fresh = db.prepare('SELECT * FROM customers WHERE id = ?').get(customerId);
            emitCustomer(fresh);
          }
        })
        .catch(() => {});
    }

    res.json({ success: true });
  } catch (err) {
    logger.error('Location update error', { error: err.message });
    res.status(500).json({ error: 'Lỗi database: ' + err.message });
  }
});

// POST /api/customer/location - Alias for frontend compatibility
router.post('/customer/location', (req, res) => {
  const { customerId, lat, lng } = req.body;
  if (!customerId || lat === undefined || lng === undefined) {
    return res.status(400).json({ error: 'Thiếu thông tin' });
  }
  db.prepare('UPDATE customers SET lat = ?, lng = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(lat, lng, customerId);
  const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(customerId);
  emitCustomer(customer);

  // Tự động tra địa chỉ từ GPS nếu khách chưa có địa chỉ.
  GeocodeService.ensureCustomerAddress(db, customerId, { lat, lng })
    .then((geo) => {
      if (geo.filled) {
        emitCustomer(db.prepare('SELECT * FROM customers WHERE id = ?').get(customerId));
      }
    })
    .catch(() => {});

  res.json({ success: true });
});

// GET /api/customers/:id/stats - Get customer stats (total revenue, monthly, last sale)
router.get('/:id/stats', (req, res) => {
  const customerId = parseInt(req.params.id);
  const { year, month } = req.query;
  
  const currentYear = year ? parseInt(year) : new Date().getFullYear();
  const currentMonth = month ? parseInt(month) : new Date().getMonth() + 1;
  
  // Tổng doanh thu (chỉ tính type='sale')
  // ⚠️ Loại trừ đơn đặt trước CHƯA giao (chưa ghi nhận doanh thu).
  const totalRevenue = db.prepare(`
    SELECT COALESCE(SUM(total), 0) as revenue FROM sales WHERE customer_id = ? AND type = 'sale' AND archived = 0 AND ${PreOrderSQL.COUNTED_FILTER_NO_ALIAS}
  `).get(customerId).revenue;

  // Doanh thu tháng này (chỉ tính type='sale')
  const monthlyRevenue = db.prepare(`
    SELECT COALESCE(SUM(total), 0) as revenue FROM sales
    WHERE customer_id = ? AND type = 'sale' AND archived = 0 AND strftime('%Y', date) = ? AND strftime('%m', date) = ? AND ${PreOrderSQL.COUNTED_FILTER_NO_ALIAS}
  `).get(customerId, currentYear.toString(), currentMonth.toString().padStart(2, '0')).revenue;

  // Số bình tháng này (chỉ tính type='sale' và price > 0 để loại sản phẩm thưởng)
  const monthlyKegs = db.prepare(`
    SELECT COALESCE(SUM(si.quantity), 0) AS kegs FROM sales s
    JOIN sale_items si ON si.sale_id = s.id
    WHERE s.customer_id = ? AND s.type = 'sale' AND s.archived = 0
      AND strftime('%Y', s.date) = ? AND strftime('%m', s.date) = ?
      AND si.price > 0
      AND ${PreOrderSQL.COUNTED_FILTER}
  `).get(customerId, currentYear.toString(), currentMonth.toString().padStart(2, '0')).kegs;
  
  // Lần giao gần nhất — dùng NGÀY GIAO THỰC (đơn đặt trước có `date` =
  // ngày giao TƯƠNG LAI nên không được dùng làm "mua gần nhất").
  const lastSale = db.prepare(`
    SELECT ${PreOrderSQL.DELIVERY_DATE_EXPR_NO_ALIAS} AS delivery_date,
           julianday('now') - julianday(${PreOrderSQL.DELIVERY_DATE_EXPR_NO_ALIAS}) as days_ago
    FROM sales
    WHERE customer_id = ? AND archived = 0 AND type = 'sale'
      AND ${PreOrderSQL.COUNTED_FILTER_NO_ALIAS}
      AND ${PreOrderSQL.NOT_FUTURE_FILTER_NO_ALIAS}
    ORDER BY delivery_date DESC LIMIT 1
  `).get(customerId, db.getVietnamDateStr());

  // Lấy keg_balance + công nợ trong 1 query duy nhất (thay vì query riêng ở res.json)
  const customer = db.prepare('SELECT keg_balance FROM customers WHERE id = ?').get(customerId);

  // Công nợ theo SỔ CÔNG NỢ (ledger) — nguồn sự thật duy nhất, KHỚP với
  // trang "Sổ công nợ" (views/debts.html). `customers.debt` chỉ là MIRROR.
  const currentDebt = DebtLedgerService.computeBalance(customerId);

  res.json({
    kegBalance: customer ? customer.keg_balance : 0,
    totalRevenue,
    monthlyRevenue,
    monthlyKegs,
    currentDebt,
    lastSaleDate: lastSale ? lastSale.delivery_date : null,
    lastSaleDaysAgo: lastSale ? Math.floor(lastSale.days_ago) : null
  });
});

// GET /api/customers/:id/sales - Get customer sales history
router.get('/:id/sales', (req, res) => {
  const customerId = parseInt(req.params.id);
  const { year, month } = req.query;
  
  let query = `
    SELECT s.id, s.date, s.total, s.deliver_kegs, s.return_kegs, s.keg_balance_after, s.type,
      COALESCE(SUM(si.quantity), 0) as item_count
    FROM sales s
    LEFT JOIN sale_items si ON si.sale_id = s.id
    WHERE s.customer_id = ? AND s.archived = 0
  `;
  
  const params = [customerId];
  
  if (year && month) {
    query += ` AND strftime('%Y-%m', s.date) = ?`;
    params.push(`${year}-${month.padStart(2, '0')}`);
  }
  
  query += ` GROUP BY s.id ORDER BY s.date DESC`;
  
  const sales = db.prepare(query).all(...params);
  
  // Get monthly totals (only type='sale') - use subquery to avoid duplication
  let monthlyTotal = 0;
  let monthlyQty = 0;
  if (year && month) {
    const monthData = db.prepare(`
      SELECT
        (SELECT COALESCE(SUM(total), 0) FROM sales WHERE customer_id = ? AND type = 'sale' AND archived = 0 AND strftime('%Y-%m', date) = ? AND ${PreOrderSQL.COUNTED_FILTER_NO_ALIAS}) as total,
        (SELECT COALESCE(SUM(quantity), 0) FROM sale_items WHERE sale_id IN (SELECT id FROM sales WHERE customer_id = ? AND type = 'sale' AND archived = 0 AND strftime('%Y-%m', date) = ? AND ${PreOrderSQL.COUNTED_FILTER_NO_ALIAS})) as qty
    `).get(customerId, `${year}-${month.padStart(2, '0')}`, customerId, `${year}-${month.padStart(2, '0')}`);
    monthlyTotal = monthData.total;
    monthlyQty = monthData.qty;
  }
  
  res.json({ sales, monthlyTotal, monthlyQty });
});

// GET /api/customers/:id/keg-history - Get customer keg history
router.get('/:id/keg-history', (req, res) => {
  const customerId = parseInt(req.params.id);
  const { year, month } = req.query;
  
  // Get current keg balance
  const customer = db.prepare('SELECT keg_balance FROM customers WHERE id = ?').get(customerId);
  const currentBalance = customer ? customer.keg_balance : 0;
  
  // Get keg history (only non-archived sales)
  let query = `
    SELECT date, deliver_kegs, return_kegs, keg_balance_after
    FROM sales
    WHERE customer_id = ? AND archived = 0
  `;
  
  const params = [customerId];
  
  if (year && month) {
    query += ` AND strftime('%Y-%m', date) = ?`;
    params.push(`${year}-${month.padStart(2, '0')}`);
  }
  
  query += ` ORDER BY date DESC LIMIT 20`;
  
  const history = db.prepare(query).all(...params);
  
  res.json({ currentBalance, history });
});

// GET /api/customers/:id/monthly-beer-detail - Chi tiết sản lượng bia theo loại trong tháng
router.get('/:id/monthly-beer-detail', (req, res) => {
  const customerId = parseInt(req.params.id);
  const { year, month } = req.query;
  
  const currentYear = year ? parseInt(year) : new Date().getFullYear();
  const currentMonth = month ? parseInt(month) : new Date().getMonth() + 1;
  const monthStr = currentMonth.toString().padStart(2, '0');
  
  try {
    // Lấy chi tiết sản lượng theo loại bia
    // Phân biệt: bia vàng (không có Đen/Den/den), bia đen (có Đen/Den/den), chai nhựa (pet)
    const detail = db.prepare(`
      SELECT 
        p.type,
        p.name as product_name,
        SUM(si.quantity) as total_liters,
        COUNT(DISTINCT s.id) as order_count
      FROM sales s
      JOIN sale_items si ON si.sale_id = s.id
      JOIN products p ON p.id = si.product_id
      WHERE s.customer_id = ?
        AND s.type = 'sale'
        AND s.archived = 0
        AND si.price > 0
        AND strftime('%Y', s.date) = ?
        AND strftime('%m', s.date) = ?
      GROUP BY p.type, p.name
      ORDER BY p.type, p.name
    `).all(customerId, currentYear.toString(), monthStr);

    // Gom nhóm theo loại: vàng, đen, chai nhựa
    let goldTotal = 0;
    let blackTotal = 0;
    let petTotal = 0;
    let boxTotal = 0;
    
    const byProduct = {};
    
    detail.forEach(item => {
      byProduct[item.product_name] = {
        type: item.type,
        liters: item.total_liters,
        orders: item.order_count
      };
      
      if (item.type === 'keg') {
        if (/đen|den/i.test(item.product_name)) {
          blackTotal += item.total_liters;
        } else {
          goldTotal += item.total_liters;
        }
      } else if (item.type === 'pet') {
        petTotal += item.total_liters;
      } else if (item.type === 'box') {
        boxTotal += item.total_liters;
      }
    });

    res.json({
      success: true,
      data: {
        year: currentYear,
        month: currentMonth,
        summary: {
          gold: goldTotal,
          black: blackTotal,
          pet: petTotal,
          box: boxTotal,
          total: goldTotal + blackTotal + petTotal + boxTotal
        },
        byProduct: byProduct
      }
    });
  } catch (err) {
    logger.error('Error fetching monthly beer detail', { error: err.message });
    res.status(500).json({ error: 'Lỗi khi lấy chi tiết sản lượng' });
  }
});

// GET /api/customers/:id/debt - Get customer debt history
router.get('/:id/debt', (req, res) => {
  const customerId = parseInt(req.params.id);

  // Số dư công nợ theo SỔ CÔNG NỢ (ledger) — nguồn sự thật duy nhất.
  // `customers.debt` chỉ là MIRROR → có thể lệch với ledger.
  const customer = db.prepare('SELECT id FROM customers WHERE id = ? AND archived = 0').get(customerId);
  const currentDebt = customer ? DebtLedgerService.computeBalance(customerId) : 0;

  // Get debt transactions (sales and payments)
  const transactions = db.prepare(`
    SELECT s.id, s.date, s.total as amount, s.payment_status, s.keg_balance_after as balance_after,
      CASE WHEN s.payment_status = 'paid' THEN 'payment' ELSE 'debt' END as type,
      CASE WHEN s.payment_status = 'paid' THEN 'Thanh toán' ELSE 'Ghi nợ' END as note
    FROM sales s
    WHERE s.customer_id = ?
    ORDER BY s.date DESC
    LIMIT 30
  `).all(customerId);

  res.json({ currentDebt, transactions });
});

module.exports = router;
