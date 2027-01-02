/**
 * BeerPOS - Database Migration System
 * ─────────────────────────────────────────────────────────────────────────────
 * Quản lý tất cả schema migrations với:
 * - Version tracking
 * - Idempotent migrations (chạy lại nhiều lần không lỗi)
 * - Rollback support (optional)
 * - Migration history
 * ─────────────────────────────────────────────────────────────────────────────
 */


const logger = require('../src/utils/logger');

// ── Constants ──────────────────────────────────────────────────────────────────

const MIGRATION_VERSION = 2026062701;
const SCHEMA_VERSION_KEY = 'schema_version';
const BUSINESS_FEATURES_VERSION = 2026041602;

// ── Helper Functions ─────────────────────────────────────────────────────────

// Log progress migration. TRUOC DAY ham nay co body rong → mọi loi migration
// bi nuot im lang, khong debug duoc. Dung logger.info de co trace khi can.
function log(message) {
  logger.info(`[MIGRATION] ${message}`);
}

function getCurrentVersion(db) {
  try {
    const row = db.prepare("SELECT value FROM sync_meta WHERE key = ?").get(SCHEMA_VERSION_KEY);
    return row ? parseInt(row.value) : 0;
  } catch (e) {
    return 0;
  }
}

function setVersion(db, version) {
  db.prepare("INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, ?)").run(SCHEMA_VERSION_KEY, version);
}

// ── Migration: Add Metadata Columns ─────────────────────────────────────────

function migrateAddMetadata(db) {
  log('Bắt đầu migration: Thêm metadata columns');

  const migrations = [
    // id (UUID) - cho các bảng chính
    { table: 'customers',      col: 'uuid',          type: 'TEXT',     default: null },
    { table: 'products',       col: 'uuid',          type: 'TEXT',     default: null },
    { table: 'sales',          col: 'uuid',          type: 'TEXT',     default: null },
    { table: 'expenses',       col: 'uuid',          type: 'TEXT',     default: null },
    { table: 'purchases',      col: 'uuid',          type: 'TEXT',     default: null },
    { table: 'payments',       col: 'uuid',          type: 'TEXT',     default: null },
    { table: 'devices',        col: 'uuid',          type: 'TEXT',     default: null },

    // created_at, updated_at, version, deleted
    { table: 'customers',      col: 'created_at',    type: 'TEXT',     default: "CURRENT_TIMESTAMP" },
    { table: 'customers',      col: 'updated_at',    type: 'TEXT',     default: "CURRENT_TIMESTAMP" },
    { table: 'customers',      col: 'version',       type: 'INTEGER',  default: '1' },
    { table: 'customers',      col: 'deleted',       type: 'INTEGER',  default: '0' },
    { table: 'customers',      col: 'monthly_expected', type: 'INTEGER', default: null },

    { table: 'products',       col: 'created_at',    type: 'TEXT',     default: "CURRENT_TIMESTAMP" },
    { table: 'products',       col: 'updated_at',    type: 'TEXT',     default: "CURRENT_TIMESTAMP" },
    { table: 'products',       col: 'version',       type: 'INTEGER',  default: '1' },
    { table: 'products',       col: 'deleted',       type: 'INTEGER',  default: '0' },

    { table: 'sales',          col: 'created_at',    type: 'TEXT',     default: "CURRENT_TIMESTAMP" },
    { table: 'sales',          col: 'updated_at',    type: 'TEXT',     default: "CURRENT_TIMESTAMP" },
    { table: 'sales',          col: 'version',       type: 'INTEGER',  default: '1' },
    { table: 'sales',          col: 'deleted',       type: 'INTEGER',  default: '0' },
    { table: 'sales',          col: 'sale_time',     type: 'TEXT',     default: null },

    { table: 'expenses',       col: 'created_at',    type: 'TEXT',     default: "CURRENT_TIMESTAMP" },
    { table: 'expenses',       col: 'updated_at',    type: 'TEXT',     default: "CURRENT_TIMESTAMP" },
    { table: 'expenses',       col: 'version',       type: 'INTEGER',  default: '1' },
    { table: 'expenses',       col: 'deleted',       type: 'INTEGER',  default: '0' },

    { table: 'purchases',      col: 'created_at',    type: 'TEXT',     default: "CURRENT_TIMESTAMP" },
    { table: 'purchases',      col: 'updated_at',    type: 'TEXT',     default: "CURRENT_TIMESTAMP" },
    { table: 'purchases',      col: 'version',       type: 'INTEGER',  default: '1' },
    { table: 'purchases',      col: 'deleted',       type: 'INTEGER',  default: '0' },

    { table: 'payments',       col: 'created_at',    type: 'TEXT',     default: "CURRENT_TIMESTAMP" },
    { table: 'payments',       col: 'updated_at',    type: 'TEXT',     default: "CURRENT_TIMESTAMP" },
    { table: 'payments',       col: 'version',       type: 'INTEGER',  default: '1' },
    { table: 'payments',       col: 'deleted',       type: 'INTEGER',  default: '0' },

    { table: 'devices',        col: 'created_at',    type: 'TEXT',     default: "CURRENT_TIMESTAMP" },
    { table: 'devices',        col: 'updated_at',    type: 'TEXT',     default: "CURRENT_TIMESTAMP" },
    { table: 'devices',        col: 'version',       type: 'INTEGER',  default: '1' },
    { table: 'devices',        col: 'deleted',       type: 'INTEGER',  default: '0' },
  ];

  let added = 0;
  for (const m of migrations) {
    try {
      // Check if column exists
      const cols = db.prepare(`PRAGMA table_info(${m.table})`).all();
      const exists = cols.some(c => c.name === m.col);

      if (!exists) {
        const defaultStr = m.default === "CURRENT_TIMESTAMP"
          ? "DEFAULT CURRENT_TIMESTAMP"
          : `DEFAULT ${m.default}`;
        db.exec(`ALTER TABLE ${m.table} ADD COLUMN ${m.col} ${m.type} ${defaultStr}`);
        added++;
        log(`  Added ${m.table}.${m.col}`);
      }
    } catch (e) {
      // Column might already exist or other error - continue
      if (!e.message.includes('duplicate column')) {
        log(`  Warning: ${m.table}.${m.col}: ${e.message}`);
      }
    }
  }

  log(`Hoàn thành migration metadata: đã thêm ${added} columns`);
  return added;
}


// ── Migration: Create Sync Queue Table (Enhanced) ─────────────────────────────

function migrateCreateSyncQueue(db) {
  log('Bắt đầu migration: Tạo bảng sync_queue (enhanced)');

  try {
    // Drop old sync_queue if exists (recreate with new schema)
    db.exec(`DROP TABLE IF EXISTS sync_queue`);

    db.exec(`
      CREATE TABLE IF NOT EXISTS sync_queue (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        uuid TEXT UNIQUE NOT NULL,
        entity TEXT NOT NULL,
        entity_id TEXT,
        entity_uuid TEXT,
        action TEXT NOT NULL,
        payload TEXT,
        priority INTEGER DEFAULT 0,
        retry_count INTEGER DEFAULT 0,
        max_retries INTEGER DEFAULT 5,
        status TEXT DEFAULT 'pending',
        error_message TEXT,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        last_attempt TEXT,
        next_retry TEXT,
        synced_at TEXT,
        device_id TEXT,
        version INTEGER DEFAULT 1
      )
    `);

    db.exec(`CREATE INDEX IF NOT EXISTS idx_sync_queue_uuid ON sync_queue(uuid)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_sync_queue_status ON sync_queue(status)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_sync_queue_entity ON sync_queue(entity, entity_id)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_sync_queue_priority ON sync_queue(priority DESC, created_at ASC)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_sync_queue_next_retry ON sync_queue(next_retry)`);

    log('Hoàn thành: Đã tạo bảng sync_queue (enhanced)');
    return true;
  } catch (e) {
    log(`Lỗi tạo sync_queue: ${e.message}`);
    return false;
  }
}

// ── Migration: Create Devices Table ──────────────────────────────────────────

function migrateCreateDevicesTable(db) {
  log('Bắt đầu migration: Tạo bảng devices');

  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS devices (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        uuid TEXT UNIQUE,
        name TEXT NOT NULL,
        type TEXT NOT NULL CHECK(type IN ('horizontal', 'vertical')),
        serial_number TEXT,
        status TEXT DEFAULT 'available' CHECK(status IN ('available', 'in_use', 'maintenance')),
        customer_id INTEGER,
        assigned_date TEXT,
        note TEXT,
        created_at TEXT DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
        version INTEGER DEFAULT 1,
        deleted INTEGER DEFAULT 0,
        FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE SET NULL
      )
    `);

    db.exec(`CREATE INDEX IF NOT EXISTS idx_devices_status ON devices(status)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_devices_type ON devices(type)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_devices_customer ON devices(customer_id)`);
    db.exec(`CREATE INDEX IF NOT EXISTS idx_devices_uuid ON devices(uuid)`);

    log('Hoàn thành: Đã tạo bảng devices');
    return true;
  } catch (e) {
    log(`Lỗi tạo devices: ${e.message}`);
    return false;
  }
}

// ── Migration: Generate UUIDs for Existing Records ──────────────────────────

function migrateGenerateUUIDs(db) {
  log('Bắt đầu migration: Tạo UUIDs cho records hiện có');

  const tables = ['customers', 'products', 'sales', 'expenses', 'purchases', 'payments', 'devices'];

function generateUUID() {
    return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function(c) {
      const r = Math.random() * 16 | 0;
      const v = c === 'x' ? r : (r & 0x3 | 0x8);
      return v.toString(16);
    });
  }

  let totalGenerated = 0;

  for (const table of tables) {
    try {
      // Get rows without UUID
      const rows = db.prepare(`SELECT id FROM ${table} WHERE uuid IS NULL OR uuid = ''`).all();

      if (rows.length > 0) {
        const updateStmt = db.prepare(`UPDATE ${table} SET uuid = ? WHERE id = ?`);

        for (const row of rows) {
          const uuid = generateUUID();
          updateStmt.run(uuid, row.id);
          totalGenerated++;
        }

        log(`  ${table}: Đã tạo ${rows.length} UUIDs`);
      }
    } catch (e) {
      log(`  Warning: ${table}: ${e.message}`);
    }
  }

  log(`Hoàn thành: Đã tạo ${totalGenerated} UUIDs`);
  return totalGenerated;
}

// ── Migration: Create Indexes for Performance ─────────────────────────────────

function migrateCreateIndexes(db) {
  log('Bắt đầu migration: Tạo indexes');

  const indexes = [
    // Customers
    { sql: `CREATE INDEX IF NOT EXISTS idx_customers_uuid ON customers(uuid)` },
    { sql: `CREATE INDEX IF NOT EXISTS idx_customers_deleted ON customers(deleted)` },
    { sql: `CREATE INDEX IF NOT EXISTS idx_customers_name ON customers(name)` },
    { sql: `CREATE INDEX IF NOT EXISTS idx_customers_phone ON customers(phone)` },

    // Products
    { sql: `CREATE INDEX IF NOT EXISTS idx_products_uuid ON products(uuid)` },
    { sql: `CREATE INDEX IF NOT EXISTS idx_products_deleted ON products(deleted)` },
    { sql: `CREATE INDEX IF NOT EXISTS idx_products_slug ON products(slug)` },
    { sql: `CREATE INDEX IF NOT EXISTS idx_products_type ON products(type)` },

    // Sales
    { sql: `CREATE INDEX IF NOT EXISTS idx_sales_uuid ON sales(uuid)` },
    { sql: `CREATE INDEX IF NOT EXISTS idx_sales_deleted ON sales(deleted)` },
    { sql: `CREATE INDEX IF NOT EXISTS idx_sales_date ON sales(date)` },
    { sql: `CREATE INDEX IF NOT EXISTS idx_sales_customer_date ON sales(customer_id, date DESC)` },
    { sql: `CREATE INDEX IF NOT EXISTS idx_sales_status ON sales(status)` },

    // Expenses
    { sql: `CREATE INDEX IF NOT EXISTS idx_expenses_uuid ON expenses(uuid)` },
    { sql: `CREATE INDEX IF NOT EXISTS idx_expenses_deleted ON expenses(deleted)` },
    { sql: `CREATE INDEX IF NOT EXISTS idx_expenses_date ON expenses(date DESC)` },
    { sql: `CREATE INDEX IF NOT EXISTS idx_expenses_category ON expenses(category)` },

    // Purchases
    { sql: `CREATE INDEX IF NOT EXISTS idx_purchases_uuid ON purchases(uuid)` },
    { sql: `CREATE INDEX IF NOT EXISTS idx_purchases_deleted ON purchases(deleted)` },
    { sql: `CREATE INDEX IF NOT EXISTS idx_purchases_date ON purchases(date DESC)` },

    // Payments
    { sql: `CREATE INDEX IF NOT EXISTS idx_payments_uuid ON payments(uuid)` },
    { sql: `CREATE INDEX IF NOT EXISTS idx_payments_deleted ON payments(deleted)` },
    { sql: `CREATE INDEX IF NOT EXISTS idx_payments_customer ON payments(customer_id)` },

    // Sale Items
    { sql: `CREATE INDEX IF NOT EXISTS idx_sale_items_sale ON sale_items(sale_id)` },
    { sql: `CREATE INDEX IF NOT EXISTS idx_sale_items_product ON sale_items(product_id)` },

    // Prices
    // ⚠️ KHÔNG tạo `idx_prices_customer_product` ở đây: index UNIQUE
    // `idx_prices_unique` (customer_id, product_id) đã phục vụ đúng tra cứu.
    // Tạo thêm index thường trùng cột → tốn disk + chậm ghi (audit repo).
    // Xem migration 071 (drop_duplicate_indexes).
  ];

  let created = 0;
  for (const idx of indexes) {
    try {
      db.exec(idx.sql);
      created++;
    } catch (e) {
      if (!e.message.includes('already exists')) {
        log(`  Warning: ${e.message}`);
      }
    }
  }

  log(`Hoàn thành: Đã tạo ${created} indexes`);
  return created;
}

// ── Migration: Add Foreign Keys ───────────────────────────────────────────────

function migrateAddForeignKeys(db) {
  log('Bắt đầu migration: Thêm foreign keys');

  const foreignKeys = [
    // Sale Items
    {
      sql: `ALTER TABLE sale_items ADD CONSTRAINT fk_sale_items_sale FOREIGN KEY (sale_id) REFERENCES sales(id)`,
      exists: () => {
        const cols = db.prepare(`PRAGMA table_info(sale_items)`).all();
        return cols.some(c => c.name === 'sale_id');
      }
    },
    {
      sql: `ALTER TABLE sale_items ADD CONSTRAINT fk_sale_items_product FOREIGN KEY (product_id) REFERENCES products(id)`,
      exists: () => {
        const cols = db.prepare(`PRAGMA table_info(sale_items)`).all();
        return cols.some(c => c.name === 'product_id');
      }
    },

    // Payments
    {
      sql: `ALTER TABLE payments ADD CONSTRAINT fk_payments_customer FOREIGN KEY (customer_id) REFERENCES customers(id)`,
      exists: () => {
        const cols = db.prepare(`PRAGMA table_info(payments)`).all();
        return cols.some(c => c.name === 'customer_id');
      }
    },
  ];

  let added = 0;
  for (const fk of foreignKeys) {
    try {
      if (fk.exists()) {
        db.exec(fk.sql);
        added++;
      }
    } catch (e) {
      // Constraint might already exist or table doesn't support ALTER TABLE ADD CONSTRAINT
      if (!e.message.includes('duplicate') && !e.message.includes('no such table')) {
        log(`  Note: ${fk.sql.substring(0, 50)}...: ${e.message}`);
      }
    }
  }

  log(`Hoàn thành migration foreign keys`);
  return added;
}

// ── Migration: Fix keg_transactions_log CHECK constraint ──────────────────────

function migrateFixKegTxLogConstraint(db) {
  log('Bắt đầu migration: Fix keg_transactions_log CHECK constraint');

  try {
    // Check if table exists
    const tableInfo = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='keg_transactions_log'").get();
    if (!tableInfo) {
      log('  Bảng keg_transactions_log không tồn tại, bỏ qua');
      return 0;
    }

    // Get current schema
    const currentSchema = db.prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='keg_transactions_log'").get();
    if (!currentSchema) return 0;

    // Check if already fixed
    if (currentSchema.sql.includes("'replacement'")) {
      log('  CHECK constraint đã được fix, bỏ qua');
      return 0;
    }

    // Recreate table with correct CHECK constraint
    db.exec('DROP TABLE IF EXISTS keg_transactions_log_new');

    db.exec(`
      CREATE TABLE keg_transactions_log_new (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        type TEXT NOT NULL CHECK(type IN ('deliver', 'collect', 'import', 'adjust', 'sell_empty', 'gift', 'lost', 'replacement', 'sale_delete', 'return', 'collect_return')),
        quantity INTEGER NOT NULL,
        exchanged INTEGER DEFAULT 0,
        purchased INTEGER DEFAULT 0,
        customer_id INTEGER,
        customer_name TEXT,
        inventory_after INTEGER NOT NULL,
        empty_after INTEGER NOT NULL,
        holding_after INTEGER NOT NULL,
        lost_after INTEGER DEFAULT 0,
        note TEXT,
        date TEXT DEFAULT CURRENT_TIMESTAMP,
        updated_at TEXT
      )
    `);

    // Copy data
    db.exec("INSERT INTO keg_transactions_log_new (id, type, quantity, exchanged, purchased, customer_id, customer_name, inventory_after, empty_after, holding_after, note, date, updated_at, lost_after) SELECT id, type, quantity, exchanged, purchased, customer_id, customer_name, COALESCE(inventory_after,0), COALESCE(empty_after,0), COALESCE(holding_after,0), note, date, updated_at, COALESCE(lost_after,0) FROM keg_transactions_log");

    // Replace table
    db.exec('DROP TABLE keg_transactions_log');
    db.exec('ALTER TABLE keg_transactions_log_new RENAME TO keg_transactions_log');

    // Recreate indexes
    db.exec('CREATE INDEX IF NOT EXISTS idx_keg_tx_log_date ON keg_transactions_log(date)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_keg_tx_log_type ON keg_transactions_log(type)');
    db.exec('CREATE INDEX IF NOT EXISTS idx_keg_tx_log_customer ON keg_transactions_log(customer_id)');

    log('  ✅ CHECK constraint đã được fix');
    return 1;
  } catch (e) {
    log(`  Lỗi: ${e.message}`);
    throw e;
  }
}

// ── Main Migration Runner ─────────────────────────────────────────────────────

function runMigrations(db) {
  const currentVersion = getCurrentVersion(db);
  log(`Schema version hiện tại: ${currentVersion}`);
  log(`Target version: ${MIGRATION_VERSION}`);

  if (currentVersion >= MIGRATION_VERSION) {
    log('Database đã được migrate, bỏ qua.');
    return { success: true, skipped: true };
  }

  const startTime = Date.now();
  const results = {
    metadataColumns: 0,
    uuids: 0,
    indexes: 0,
    actionLogs: false,
    syncQueue: false,
    devices: false,
  };

  // Run migrations in order
  const migrationSteps = [
    { name: 'metadata', fn: () => migrateAddMetadata(db) },
    { name: 'uuids', fn: () => migrateGenerateUUIDs(db) },
    // `action_logs` đã bị bỏ ở migration 056 (bảng chết — không code nào ghi vào).
    // KHÔNG tạo lại ở đây, nếu không nó sẽ sống lại mỗi lần boot.
    { name: 'syncQueue', fn: () => migrateCreateSyncQueue(db) },
    { name: 'devices', fn: () => migrateCreateDevicesTable(db) },
    { name: 'indexes', fn: () => migrateCreateIndexes(db) },
    { name: 'foreignKeys', fn: () => migrateAddForeignKeys(db) },
    { name: 'kegTxConstraint', fn: () => migrateFixKegTxLogConstraint(db) },
  ];

  for (const step of migrationSteps) {
    try {
      log(`\n[${step.name.toUpperCase()}]`);
      const result = step.fn();

      if (typeof result === 'number') {
        results[step.name] = result;
      } else if (typeof result === 'boolean') {
        results[step.name] = result;
      }
    } catch (e) {
      log(`Lỗi trong migration [${step.name}]: ${e.message}`);
      throw e; // Stop migration on error
    }
  }

  // ── Driver Portal migration (043) ───────────────────────────────────────
  // Chạy SAU main migrations, idempotent (CREATE TABLE IF NOT EXISTS / PRAGMA check).
  // Rollback an toàn: chỉ xóa bảng driver, không đụng dữ liệu kinh doanh.
  // DB mới tạo bảng sales/auth_sessions SAU lần chạy này. Nếu 043 ném lỗi,
  // cả chuỗi phía sau (kể cả audit_logs) bị bỏ, và schema_version không được
  // ghi nên lần mở sau sẽ chạy lại.
  const coreReady = db.prepare(
    "SELECT name FROM sqlite_master WHERE type = 'table' AND name IN ('sales', 'auth_sessions')"
  ).all().map((row) => row.name);
  if (!coreReady.includes('sales') || !coreReady.includes('auth_sessions')) {
    log('[DRIVER_PORTAL] Bảng sales hoặc auth_sessions chưa có, hoãn 043. Không nâng schema_version.');
    return { success: false, pending: true };
  }
  try {
    const driverMigration = require('./migrations/043_driver_portal');
    driverMigration.up(db);
    log('[DRIVER_PORTAL] Migration 043 applied');
  } catch (e) {
    log(`[DRIVER_PORTAL] Migration error: ${e.message}`);
    throw e;
  }

  // Update version
  setVersion(db, MIGRATION_VERSION);

  const elapsed = Date.now() - startTime;
  log(`\n✓ Migration hoàn thành trong ${elapsed}ms`);
  log(`  Schema version: ${currentVersion} → ${MIGRATION_VERSION}`);
  log(`  Kết quả:`, results);

  return {
    success: true,
    version: MIGRATION_VERSION,
    elapsed,
    results
  };
}

// ── Business Features Migration ───────────────────────────────────────────────
// Run separately after main migrations

function runBusinessFeaturesMigration(db) {
  const currentVersion = getCurrentVersion(db);

  // Only run if main migrations completed
  if (currentVersion < MIGRATION_VERSION) {
    log('Skipping business features: main migrations not complete');
    return { success: false, skipped: true };
  }

  // Check if already run
  const bizVersion = getBusinessFeaturesVersion(db);
  if (bizVersion >= BUSINESS_FEATURES_VERSION && businessTablesPresent(db)) {
    log('Business features already migrated');
    return { success: true, skipped: true };
  }

  // Version gate có thể đã được set nhưng bảng thực tế chưa tồn tại
  // (bug lịch sử: 004 từng tạo bảng trong file DB riêng thay vì DB chính).
  // Trường hợp này phải chạy lại 004 để tạo bảng còn thiếu.
  if (bizVersion >= BUSINESS_FEATURES_VERSION) {
    log('[BUSINESS_FEATURES] Version đã đủ nhưng bảng nghiệp vụ còn thiếu → chạy lại migration 004');
  }

  log(`\n[BUSINESS_FEATURES] Running business features migration...`);
  log(`  Current version: ${bizVersion}, Target: ${BUSINESS_FEATURES_VERSION}`);

  try {
    // Run business features migration
    const businessMigration = require('./migrations/004_business_features');
    businessMigration.runMigration(db);

    // Update version
    db.prepare("INSERT OR REPLACE INTO sync_meta (key, value) VALUES (?, ?)")
      .run('business_features_version', BUSINESS_FEATURES_VERSION);

    log('[BUSINESS_FEATURES] Migration completed!');
    return { success: true, version: BUSINESS_FEATURES_VERSION };
  } catch (e) {
    log(`[BUSINESS_FEATURES] Migration error: ${e.message}`);
    return { success: false, error: e.message };
  }
}

function getBusinessFeaturesVersion(db) {
  try {
    const row = db.prepare("SELECT value FROM sync_meta WHERE key = 'business_features_version'").get();
    return row ? parseInt(row.value) : 0;
  } catch (e) {
    return 0;
  }
}

/**
 * Kiểm tra các bảng nghiệp vụ của 004_business_features đã tồn tại thật chưa.
 * Dùng để tránh bỏ qua migration chỉ vì version đã được set.
 */
function businessTablesPresent(db) {
  const required = ['customer_segments', 'delivery_schedules', 'debt_transactions'];
  try {
    const existing = db
      .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (?, ?, ?)")
      .all(...required)
      .map((r) => r.name);
    return required.every((t) => existing.includes(t));
  } catch (e) {
    return false;
  }
}

// ── Driver Portal migration (043) ─────────────────────────────────────────────
// Chạy ĐỘC LẬP với version gate của main migration (main đã chạy xong trước đó).
// Idempotent: CREATE TABLE IF NOT EXISTS + kiểm tra PRAGMA trước khi ALTER.
// Rollback an toàn: chỉ xóa bảng driver, không đụng dữ liệu kinh doanh.
function runDriverPortalMigration(db) {
  try {
    const driverMigration = require('./migrations/043_driver_portal');
    driverMigration.up(db);
    log('[DRIVER_PORTAL] Migration 043 applied');
    return { success: true };
  } catch (e) {
    log(`[DRIVER_PORTAL] Migration error: ${e.message}`);
    return { success: false, error: e.message };
  }
}

// ── Driver Staff & Salary migration (044) ───────────────────────────────────
// Chạy ĐỘC LẬP với version gate (như 043). Idempotent: CREATE TABLE IF NOT EXISTS.
// Rollback an toàn: chỉ xoá bảng lương tài xế.
function runDriverStaffMigration(db) {
  try {
    const migration = require('./migrations/044_driver_staff_salary');
    migration.up(db);
    log('[DRIVER_STAFF] Migration 044 applied');
    return { success: true };
  } catch (e) {
    log(`[DRIVER_STAFF] Migration error: ${e.message}`);
    return { success: false, error: e.message };
  }
}

// ── Driver Keg Receipt migration (045) ─────────────────────────────────────
// Chạy ĐỘC LẬP với version gate (như 043/044). Idempotent: CREATE TABLE IF NOT EXISTS.
// Rollback an toàn: chỉ xoá bảng phiếu thu vỏ.
function runDriverKegReceiptMigration(db) {
  try {
    const migration = require('./migrations/045_driver_keg_receipt');
    migration.up(db);
    log('[DRIVER_KEG_RECEIPT] Migration 045 applied');
    return { success: true };
  } catch (e) {
    log(`[DRIVER_KEG_RECEIPT] Migration error: ${e.message}`);
    return { success: false, error: e.message };
  }
}

// ── Driver Salary by Work Days migration (046) ─────────────────────────────
// Chạy ĐỘC LẬP với version gate (như 043/044/045). Idempotent: CREATE TABLE IF NOT EXISTS.
// Rollback an toàn: chỉ gỡ cột mới.
function runDriverWorkDaysMigration(db) {
  try {
    const migration = require('./migrations/046_driver_salary_workdays');
    migration.up(db);
    log('[DRIVER_WORKDAYS] Migration 046 applied');
    return { success: true };
  } catch (e) {
    log(`[DRIVER_WORKDAYS] Migration error: ${e.message}`);
    return { success: false, error: e.message };
  }
}

// ── Driver Salary Advance migration (047) ───────────────────────────────────
// Ứng lương tài xế: admin ghi nhận khoản ứng, tự động trừ khi chốt lương.
// Chạy ĐỘC LẬP với version gate (như 043/044/045/046). Idempotent.
function runDriverSalaryAdvanceMigration(db) {
  try {
    const migration = require('./migrations/047_driver_salary_advance');
    migration.up(db);
    log('[DRIVER_SALARY_ADVANCE] Migration 047 applied');
    return { success: true };
  } catch (e) {
    log(`[DRIVER_SALARY_ADVANCE] Migration error: ${e.message}`);
    return { success: false, error: e.message };
  }
}

// ── Missing Business Tables migration (048) ─────────────────────────────────
// Bù các bảng/cột nghiệp vụ bị THIẾU do 004_business_features bị skip
// (version gate của DB cao hơn BUSINESS_FEATURES_VERSION trong code).
// Chạy ĐỘC LẬP, idempotent: CREATE TABLE IF NOT EXISTS + ALTER bọc try/catch.
// Rollback an toàn: chỉ gỡ bảng/cột mới, không đụng dữ liệu kinh doanh.
function runMissingBusinessTablesMigration(db) {
  try {
    const migration = require('./migrations/048_missing_business_tables');
    migration.up(db);
    log('[MISSING_BUSINESS_TABLES] Migration 048 applied');
    return { success: true };
  } catch (e) {
    log(`[MISSING_BUSINESS_TABLES] Migration error: ${e.message}`);
    return { success: false, error: e.message };
  }
}

// ── Daily Report Notify migration (049) ──────────────────────────────────────
// Lịch sử gửi báo cáo tự động (Zalo/Telegram) + seed setting cho kênh báo cáo.
// Chạy ĐỘC LẬP, idempotent: CREATE TABLE IF NOT EXISTS + INSERT OR IGNORE setting.
// Rollback an toàn: chỉ gỡ bảng `report_notifications` (không đụng dữ liệu kinh doanh).
function runDailyReportNotifyMigration(db) {
  try {
    const migration = require('./migrations/049_daily_report_notify');
    migration.up(db);
    log('[DAILY_REPORT_NOTIFY] Migration 049 applied');
    return { success: true };
  } catch (e) {
    log(`[DAILY_REPORT_NOTIFY] Migration error: ${e.message}`);
    return { success: false, error: e.message };
  }
}

// ── Audit Log migration (050) ────────────────────────────────────────────────
// Nhật ký thao tác: ai làm gì, lúc nào, thay đổi gì.
// Chạy ĐỘC LẬP, idempotent: CREATE TABLE IF NOT EXISTS + CREATE INDEX IF NOT EXISTS.
// Rollback an toàn: chỉ gỡ bảng `audit_logs` (không đụng dữ liệu kinh doanh).
function runAuditLogMigration(db) {
  try {
    const migration = require('./migrations/050_audit_log');
    migration.up(db);
    log('[AUDIT_LOG] Migration 050 applied');
    return { success: true };
  } catch (e) {
    log(`[AUDIT_LOG] Migration error: ${e.message}`);
    return { success: false, error: e.message };
  }
}

// ── Driver Push Notifications migration (051) ──────────────────────────────────
// Web Push cho tài xế: lưu subscription của thiết bị + lịch sử gửi + seed setting.
// Chạy ĐỘC LẬP, idempotent: CREATE TABLE IF NOT EXISTS + INSERT OR IGNORE setting.
// Rollback an toàn: chỉ gỡ 2 bảng mới (không đụng dữ liệu kinh doanh).
function runDriverPushMigration(db) {
  try {
    const migration = require('./migrations/051_driver_push_notifications');
    migration.up(db);
    log('[DRIVER_PUSH] Migration 051 applied');
    return { success: true };
  } catch (e) {
    log(`[DRIVER_PUSH] Migration error: ${e.message}`);
    return { success: false, error: e.message };
  }
}

// ── Zalo OA OAuth v4 migration (052) ───────────────────────────────────────────
// Seed setting cho OAuth v4 (refresh_token / app_id / secret_key) để làm mới
// access token Zalo (hết hạn sau 25 giờ) mà không cần admin vào UI mỗi ngày.
// Chạy ĐỘC LẬP, idempotent: INSERT OR IGNORE setting.
// Rollback an toàn: chỉ gỡ 3 setting mới (không đụng dữ liệu kinh doanh).
function runZaloOauthMigration(db) {
  try {
    const migration = require('./migrations/052_zalo_oa_oauth_v4');
    migration.up(db);
    log('[ZALO_OAUTH] Migration 052 applied');
    return { success: true };
  } catch (e) {
    log(`[ZALO_OAUTH] Migration error: ${e.message}`);
    return { success: false, error: e.message };
  }
}

// ── Debt Management migration (053) ───────────────────────────────────────────
// Sổ công nợ Gia Huy: 7 bảng mới (`debt_*`) làm nguồn sự thật cho công nợ.
// Chạy ĐỘC LẬP, idempotent (CREATE TABLE IF NOT EXISTS + INSERT OR IGNORE setting).
// Rollback an toàn: chỉ gỡ 7 bảng mới (không đụng dữ liệu kinh doanh).
function runDebtManagementMigration(db) {
  try {
    const migration = require('./migrations/053_debt_management');
    migration.up(db);
    log('[DEBT_MANAGEMENT] Migration 053 applied');
    return { success: true };
  } catch (e) {
    log(`[DEBT_MANAGEMENT] Migration error: ${e.message}`);
    return { success: false, error: e.message };
  }
}

// ── Debt sale credit flag migration (054) ─────────────────────────────────────
// Cột `sales.is_credit` — dấu hiệu bền vững "đơn này là bán chịu" (đơn được
// tạo với cờ `debt`). Cần cột này vì module Sổ Công nợ ghi nợ khi DELIVERED
// (sau khi đơn đã tạo, cờ `debt` trong payload không còn tồn tại).
// Chạy ĐỘC LẬP, idempotent: ALTER TABLE ADD COLUMN có kiểm tra PRAGMA trước.
// Rollback an toàn: chỉ gỡ cột `sales.is_credit` (không đụng dữ liệu khác).
function runDebtSaleCreditFlagMigration(db) {
  try {
    const migration = require('./migrations/054_debt_sale_credit_flag');
    migration.up(db);
    log('[DEBT_CREDIT_FLAG] Migration 054 applied');
    return { success: true };
  } catch (e) {
    log(`[DEBT_CREDIT_FLAG] Migration error: ${e.message}`);
    return { success: false, error: e.message };
  }
}

// ── Business day cutoff migration (055) ──────────────────────────────────────
// Ngày nghiệp vụ: đơn tạo SAU giờ chốt (mặc định 19:00 giờ VN) thuộc ngày
// hôm sau. Thêm `sales.created_on` + `debt_transactions.business_date`.
// Chạy ĐỘC LẬP, idempotent: ALTER TABLE ADD COLUMN có kiểm tra PRAGMA trước.
// Rollback an toàn: chỉ gỡ 2 cột + 2 index + 1 setting.
function runBusinessDayCutoffMigration(db) {
  try {
    const migration = require('./migrations/055_business_day_cutoff');
    migration.up(db);
    log('[BUSINESS_DAY] Migration 055 applied');
    return { success: true };
  } catch (e) {
    log(`[BUSINESS_DAY] Migration error: ${e.message}`);
    return { success: false, error: e.message };
  }
}

// ── Audit log unification migration (056) ─────────────────────────────────────
// Thêm `actor_username` + `ip_address` cho `product_audit_log` &
// `keg_transactions_log`, tạo index composite, drop bảng chết `action_logs`,
// seed setting retention. Chạy idempotent.
function runAuditLogUnificationMigration(db) {
  try {
    const migration = require('./migrations/056_audit_log_unification');
    migration.up(db);
    log('[AUDIT] Migration 056 applied');
    return { success: true };
  } catch (e) {
    log(`[AUDIT] Migration error: ${e.message}`);
    return { success: false, error: e.message };
  }
}

// ── Driver attendance migration (057) ────────────────────────────────────────
// Bảng chấm công tài xế: admin tick tay từng ngày (kể cả Chủ Nhật) → ngày đó
// được cộng vào số ngày làm khi tính lương. Chạy ĐỘC LẬP, idempotent.
function runDriverAttendanceMigration(db) {
  try {
    const migration = require('./migrations/057_driver_attendance');
    migration.up(db);
    log('[DRIVER_ATTENDANCE] Migration 057 applied');
    return { success: true };
  } catch (e) {
    log(`[DRIVER_ATTENDANCE] Migration error: ${e.message}`);
    return { success: false, error: e.message };
  }
}

// ── Business regions migration (058) ──────────────────────────────────────
// Danh mục 9 khu vực kinh doanh + phân công tài xế + snapshot khu vực trên đơn.
// Chạy ĐỘC LẬP, idempotent: CREATE TABLE IF NOT EXISTS + PRAGMA check trước ALTER.
// Rollback an toàn: chỉ gỡ bảng/cột MỚI (không đụng dữ liệu kinh doanh).
function runBusinessRegionsMigration(db) {
  try {
    const migration = require('./migrations/058_business_regions');
    migration.up(db);
    log('[BUSINESS_REGIONS] Migration 058 applied');
    return { success: true };
  } catch (e) {
    log('[BUSINESS_REGIONS] Migration error: ' + e.message);
    return { success: false, error: e.message };
  }
}

// ── Sale dispatch status migration (059) ───────────────────────────────────
// Cờ `sales.dispatch_status`: đánh dấu đơn MỚI đã đi qua hệ thống điều phố
// ('AUTO' / 'MANUAL' / 'UNASSIGNED'). Đơn cũ (NULL) = trước khi có hệ thống
// phân tuyến → không hiện trong danh sách "Đơn chờ điều phố".
// Chạy ĐỘC LẬP, idempotent.
function runSaleDispatchStatusMigration(db) {
  try {
    const migration = require('./migrations/059_sale_dispatch_status');
    migration.up(db);
    log('[SALE_DISPATCH_STATUS] Migration 059 applied');
    return { success: true };
  } catch (e) {
    log('[SALE_DISPATCH_STATUS] Migration error: ' + e.message);
    return { success: false, error: e.message };
  }
}

// ── Sale region dispatch backfill migration (060) ───────────────────────────
// Vá snapshot `sales.region_id` / `region_name` + `dispatch_status` cho các đơn
// tạo trong "kỷ nguyên điều phố" (từ ngày hệ thống khu vực bật). Đơn cũ hơn
// KHÔNG bị đụng tới → không tràn danh sách "Đơn chờ điều phố".
// Chạy ĐỘC LẬP, idempotent.
function runSaleRegionDispatchBackfillMigration(db) {
  try {
    const migration = require('./migrations/060_sale_region_dispatch_backfill');
    migration.up(db);
    log('[SALE_REGION_BACKFILL] Migration 060 applied');
    return { success: true };
  } catch (e) {
    log('[SALE_REGION_BACKFILL] Migration error: ' + e.message);
    return { success: false, error: e.message };
  }
}

// ── Sepay debt settlement migration (061) ─────────────────────────────────────
// Gạch nợ công nợ tự động từ giao dịch Sepay: bảng `sepay_transactions`
// (nhật ký giao dịch) + `sepay_settings` (cấu hình) + cột `customers.debt_code`
// (mã định danh nhúng vào nội dung chuyển khoản).
// Chạy ĐỘC LẬP, idempotent.
function runSepayDebtSettlementMigration(db) {
  try {
    const migration = require('./migrations/061_sepay_debt_settlement');
    migration.up(db);
    log('[SEPAY] Migration 061 applied');
    return { success: true };
  } catch (e) {
    log('[SEPAY] Migration error: ' + e.message);
    return { success: false, error: e.message };
  }
}

// ── Debt Zalo notify migration (062) ─────────────────────────────────────────
// Schema thông báo công nợ Zalo: bảng `debt_notifications` (nhật ký gửi)
// + settings liên quan. Kênh gửi hiện tại là BeerZaloHub (xem migration 087/088).
// Chạy ĐỘC LẬP, idempotent.
function runDebtZaloNotifyMigration(db) {
  try {
    const migration = require('./migrations/062_debt_zalo_notify_omicall');
    migration.up(db);
    log('[DEBT_NOTIFY] Migration 062 applied');
    return { success: true };
  } catch (e) {
    log('[DEBT_NOTIFY] Migration error: ' + e.message);
    return { success: false, error: e.message };
  }
}

// ── Sepay auto-poll migration (063) ────────────────────────────────────────────
// Bổ sung cột cấu hình cho cơ chế tự động đối soát định kỳ qua API SePay.
// Nhờ đó hệ thống TỰ gạch nợ (mỗi N phút) kể cả khi webhook lỗi/chưa cấu hình.
// Chạy ĐỘC LẬP, idempotent (kiểm tra PRAGMA table_info trước khi ADD COLUMN).
function runSepayAutoPollMigration(db) {
  try {
    const migration = require('./migrations/063_sepay_auto_poll');
    migration.up(db);
    log('[SEPAY] Migration 063 applied');
    return { success: true };
  } catch (e) {
    log('[SEPAY] Migration error: ' + e.message);
    return { success: false, error: e.message };
  }
}

// ── Customer closure migration (064) ───────────────────────────────────────────
// Phiếu "Chốt khách ngừng bán": lưu dấu vết thu hồi vỏ + hàng, hoàn cọc,
// chốt công nợ và lưu trữ khách. Chạy ĐỘC LẬP, idempotent.
function runCustomerClosureMigration(db) {
  try {
    const migration = require('./migrations/064_customer_closure');
    migration.up(db);
    log('[CUSTOMER_CLOSURE] Migration 064 applied');
    return { success: true };
  } catch (e) {
    log('[CUSTOMER_CLOSURE] Migration error: ' + e.message);
    return { success: false, error: e.message };
  }
}

// ── Customer closure devices migration (065) ───────────────────────────────────
// Phiếu chốt khách ngừng bán: ghi lại THIẾT BỊ (tủ lạnh) thu hồi về kho.
// Chạy ĐỘC LẬP, idempotent.
function runCustomerClosureDevicesMigration(db) {
  try {
    const migration = require('./migrations/065_customer_closure_devices');
    migration.up(db);
    log('[CUSTOMER_CLOSURE_DEVICES] Migration 065 applied');
    return { success: true };
  } catch (e) {
    log('[CUSTOMER_CLOSURE_DEVICES] Migration error: ' + e.message);
    return { success: false, error: e.message };
  }
}

// ── Sale preorder migration (066) ─────────────────────────────────────────────
// Đặt hàng trước: Admin tạo đơn cho ngày giao mong muốn. Đơn CHỜ tới 07:00 sáng
// ngày giao mới được đẩy vào giao hàng (ghi nhận doanh thu + gán tài xế).
// Thêm 3 cột: `sales.preorder_status`, `sales.preorder_date`,
// `sales.preorder_released_at`. Chạy ĐỘC LẬP, idempotent.
function runSalePreorderMigration(db) {
  try {
    const migration = require('./migrations/066_sale_preorder');
    migration.up(db);
    log('[SALE_PREORDER] Migration 066 applied');
    return { success: true };
  } catch (e) {
    log('[SALE_PREORDER] Migration error: ' + e.message);
    return { success: false, error: e.message };
  }
}

// ── Sepay smart matching migration (067) ──────────────────────────────────────
// Gạch nợ thông minh: lưu số tài khoản ngân hàng của khách + thông tin người
// gửi & cách khớp trên mỗi giao dịch Sepay. Khách CK theo số tài khoản (không
// quét mã QR) → hệ thống tự nhận diện & gạch nợ.
// Chạy ĐỘC LẬP, idempotent.
function runSepaySmartMatchingMigration(db) {
  try {
    const migration = require('./migrations/067_sepay_smart_matching');
    migration.up(db);
    log('[SEPAY_SMART] Migration 067 applied');
    return { success: true };
  } catch (e) {
    log('[SEPAY_SMART] Migration error: ' + e.message);
    return { success: false, error: e.message };
  }
}

// Đối soát phiếu giao hàng 1 lần + khoá số liệu đã xác nhận:
// thêm `delivery_records.reconciled_at` / `reconciled_by` / `confirmed_by`.
// Chạy ĐỘC LẬP, idempotent.
function runDeliveryReconciliationLockMigration(db) {
  try {
    const migration = require('./migrations/068_delivery_reconciliation_lock');
    migration.up(db);
    log('[DELIVERY_RECON_LOCK] Migration 068 applied');
    return { success: true };
  } catch (e) {
    log('[DELIVERY_RECON_LOCK] Migration error: ' + e.message);
    return { success: false, error: e.message };
  }
}

// ── Debt notification jobs migration (069) ───────────────────────────────────
// Hàng đợi bền vững (durable queue) cho thông báo công nợ + ràng buộc 1:1
// (1 khách ↔ 1 nhóm Zalo) trên `debt_customer_groups`.
// Chạy ĐỘC LẬP, idempotent. KHÔNG tạo unique index nếu dữ liệu đang trùng.
function runDebtNotificationJobsMigration(db) {
  try {
    const migration = require('./migrations/069_debt_notification_jobs');
    migration.up(db);
    log('[DEBT_NOTIFY_JOBS] Migration 069 applied');
    return { success: true };
  } catch (e) {
    log('[DEBT_NOTIFY_JOBS] Migration error: ' + e.message);
    return { success: false, error: e.message };
  }
}

// ── Driver cash collections migration (070) ─────────────────────────────────
// Thu tiền mặt của tài xế tại điểm giao + phiếu bàn giao tiền mặt cuối ngày.
// Chạy ĐỘC LẬP, idempotent. Rollback an toàn: chỉ gỡ 2 bảng mới.
function runDriverCashCollectionsMigration(db) {
  try {
    const migration = require('./migrations/070_driver_cash_collections');
    migration.up(db);
    log('[DRIVER_CASH] Migration 070 applied');
    return { success: true };
  } catch (e) {
    log('[DRIVER_CASH] Migration error: ' + e.message);
    return { success: false, error: e.message };
  }
}

// ── Drop duplicate indexes migration (071) ─────────────────────────────────
// Dọn 14 nhóm index TRÙNG CỘT phát hiện trong audit repo (mỗi nhóm = 2 cây
// index cho cùng một tập cột → tốn disk + chậm ghi). Migration cũ giữ nguyên;
// index UNIQUE và index đang được test yêu cầu đều được giữ.
// Chạy ĐỘC LẬP, idempotent: chỉ DROP index khi index giữ lại tồn tại và có
// đúng cột. KHÔNG đụng dữ liệu.
function runDropDuplicateIndexesMigration(db) {
  try {
    const migration = require('./migrations/071_drop_duplicate_indexes');
    migration.up(db);
    log('[DROP_DUP_INDEX] Migration 071 applied');
    return { success: true };
  } catch (e) {
    log('[DROP_DUP_INDEX] Migration error: ' + e.message);
    return { success: false, error: e.message };
  }
}

// ── Purge orphan notification jobs migration (072) ─────────────────────────
// Dọn job thông báo của khách hàng ĐÃ BỊ XOÁ cứng. Job mồ côi nằm ở
// trạng thái 'queued' mãi mãi và (do ORDER BY created_at ASC) chiếm hết
// LIMIT của leaseJobs → nghẽn hàng đợi, job hợp lệ của khách còn tồn tại
// không bao giờ được gửi.
// Chuyển sang 'cancelled' (terminal) — KHÔNG xoá dòng dữ liệu.
function runPurgeOrphanNotificationJobsMigration(db) {
  try {
    const migration = require('./migrations/072_purge_orphan_notification_jobs');
    migration.up(db);
    log('[PURGE_ORPHAN_JOBS] Migration 072 applied');
    return { success: true };
  } catch (e) {
    log('[PURGE_ORPHAN_JOBS] Migration error: ' + e.message);
    return { success: false, error: e.message };
  }
}

// ── Backfill reward deduction columns migration (073) ─────────────────────
// Mô hình mới "bia thưởng nằm BÊN TRONG số lượng đặt" cần mỗi dòng
// `sale_items` lưu rõ: quantity (đặt), paid_quantity (tính tiền),
// reward_quantity (thưởng giao). Migration này backfill tương thích cho
// dữ liệu CŨ (mô hình tách row) mà KHÔNG đổi số liệu lịch sử.
// Chạy ĐỘC LẬP, idempotent.
function runBackfillRewardDeductionMigration(db) {
  try {
    const migration = require('./migrations/073_backfill_reward_deduction_columns');
    migration.up(db);
    log('[REWARD_DEDUCTION] Migration 073 applied');
    return { success: true };
  } catch (e) {
    log('[REWARD_DEDUCTION] Migration error: ' + e.message);
    return { success: false, error: e.message };
  }
}

// ── Phase 2K notification job event columns migration (074) ────────────────
// Provider `beer_zalo_hub` (Phase 2K) đẩy SỰ KIỆN công nợ sang BeerZaloHub
// thay vì gửi tin nhắn. Để dựng được event, hàng đợi phải mang thêm:
// loại bút toán, loại event Phase 2K, phương thức thanh toán, thời điểm
// nghiệp vụ, ngày nghiệp vụ và ghi chú.
// ADDITIVE — chỉ thêm CỘT nullable, KHÔNG sửa/xoá dữ liệu lịch sử.
function runPhase2kNotificationJobColumnsMigration(db) {
  try {
    const migration = require('./migrations/074_phase2k_notification_job_event_columns');
    migration.up(db);
    log('[PHASE2K] Migration 074 applied');
    return { success: true };
  } catch (e) {
    log('[PHASE2K] Migration error: ' + e.message);
    return { success: false, error: e.message };
  }
}

// ── `mapping_id` trên `debt_customer_groups` (075) ───────────────────────────
// BeerPOS giữ `debt_customer_groups` là MIRROR của mapping ở BeerZaloHub.
// Để GỠ liên kết đúng mapping (không tắt nhầm mapping của khách khác —
// BeerZaloHub cho phép 1 nhóm phục vụ N khách), BeerPOS cần lưu `mapping_id`
// mà BeerZaloHub cấp.
// ADDITIVE — chỉ thêm CỘT nullable, KHÔNG sửa/xóa dữ liệu lịch sử.
function runAddMappingIdToCustomerGroupsMigration(db) {
  try {
    const migration = require('./migrations/075_add_mapping_id_to_customer_groups');
    migration.up(db);
    log('[MAPPING-ID] Migration 075 applied');
    return { success: true };
  } catch (e) {
    log('[MAPPING-ID] Migration error: ' + e.message);
    return { success: false, error: e.message };
  }
}

// ── Backfill dữ liệu sự kiện Phase 2K cho job cũ (076) ───────────────────────
// Một số job cũ được ghi vào `debt_notification_jobs` mà KHÔNG có dữ liệu
// Phase 2K → worker dựng event thất bại với lỗi VĨNH VIỄN → thông báo
// không bao giờ tới khách. Migration này điền lại dữ liệu đó, đọc từ
// `debt_transactions` (nguồn sự thật), KHÔNG đoán.
function runBackfillPhase2kNotificationJobEventDataMigration(db) {
  try {
    const migration = require('./migrations/076_backfill_phase2k_notification_job_event_data');
    migration.up(db);
    log('[PHASE2K-BACKFILL] Migration 076 applied');
    return { success: true };
  } catch (e) {
    log('[PHASE2K-BACKFILL] Migration error: ' + e.message);
    return { success: false, error: e.message };
  }
}

// ── Thông tin ngân hàng nhận lương cho nhân viên (077) ───────────────────────
// Sales và tài xế đều có bank_code / bank_account / bank_account_name để
// dựng QR chuyển lương (VietQR). ADDITIVE — chỉ thêm cột nullable.
function runStaffBankPayoutMigration(db) {
  try {
    const migration = require('./migrations/077_staff_bank_payout');
    migration.up(db);
    log('[STAFF-BANK] Migration 077 applied');
    return { success: true };
  } catch (e) {
    log('[STAFF-BANK] Migration error: ' + e.message);
    return { success: false, error: e.message };
  }
}

// ── Đối soát vỏ tại khách khi giao hàng (079) ───────────────────────────────
// Bảng `keg_reconciliations` — mỗi phiếu giao/hóa đơn đối soát vỏ 1 lần:
//   LOST = N - R - T  (N: vỏ khách đang chịu, R: vỏ rỗng thu, T: vỏ nguyên tồn)
// KHÔNG cộng dồn lũy kế; bản ghi bất biến, điều chỉnh bằng cột riêng.
function runKegReconciliationMigration(db) {
  try {
    const migration = require('./migrations/079_keg_reconciliation');
    migration.up(db);
    log('[KEG_RECON] Migration 079 applied');
    return { success: true };
  } catch (e) {
    log('[KEG_RECON] Migration error: ' + e.message);
    return { success: false, error: e.message };
  }
}

// ── Gia cố bảng đối soát vỏ (080) ───────────────────────────────────────────
//  - FK tới delivery_records / sales (dọn dữ liệu mồ côi)
//  - Trigger chặn ghi đè số liệu gốc (bản ghi bất biến ở mức DB)
//  - Index theo id cho danh sách mới nhất trước
function runKegReconciliationHardeningMigration(db) {
  try {
    const migration = require('./migrations/080_keg_reconciliation_hardening');
    migration.up(db);
    log('[KEG_RECON] Migration 080 applied');
    return { success: true };
  } catch (e) {
    log('[KEG_RECON] Migration hardening error: ' + e.message);
    return { success: false, error: e.message };
  }
}

// ── Thông báo vỏ thất lạc (081) ─────────────────────────────────────────────
//  - Cột số liệu vỏ trên `debt_notification_jobs` (adapter dựng sự kiện KEG_LOST)
//  - Setting `keg_lost_notify_enabled` (mặc định bật; rollback = '0')
function runPromoProgramsMigration(db) {
  try {
    const migration = require('./migrations/082_promo_programs');
    migration.up(db);
    log('[PROMO] Migration 082 applied');
    return { success: true };
  } catch (e) {
    log('[PROMO] Migration 082 error: ' + e.message);
    return { success: false, error: e.message };
  }
}

function runKegLossNotificationMigration(db) {
  try {
    const migration = require('./migrations/081_keg_loss_notification');
    migration.up(db);
    log('[KEG_RECON] Migration 081 applied');
    return { success: true };
  } catch (e) {
    log('[KEG_RECON] Migration 081 error: ' + e.message);
    return { success: false, error: e.message };
  }
}

// ── Mã hóa đơn trong giao dịch Sepay (083) ─────────────────────────────────
// Lưu sales.id trích được từ nội dung "HD<id>" để đối chiếu/gạch đúng hóa đơn.
// ADDITIVE — chỉ thêm cột nullable, không đụng dữ liệu kinh doanh.
function runSepayInvoiceReferenceMigration(db) {
  try {
    const migration = require('./migrations/083_sepay_invoice_reference');
    migration.up(db);
    log('[SEPAY-INVOICE] Migration 083 applied');
    return { success: true };
  } catch (e) {
    log('[SEPAY-INVOICE] Migration 083 error: ' + e.message);
    return { success: false, error: e.message };
  }
}

// ── Khách tiềm năng từ landing + cảnh báo vận hành (084) ────────────────────
// Bảng `landing_leads` (form báo giá ngoài trang chủ) + `ops_alerts`
// (mốc chống spam cảnh báo). ADDITIVE — chỉ tạo bảng mới.
function runLandingLeadsOpsAlertsMigration(db) {
  try {
    const migration = require('./migrations/084_landing_leads_ops_alerts');
    migration.up(db);
    log('[LEADS-OPS] Migration 084 applied');
    return { success: true };
  } catch (e) {
    log('[LEADS-OPS] Migration 084 error: ' + e.message);
    return { success: false, error: e.message };
  }
}

// ── Chi phí nhân công gắn với trả lương (085) ────────────────────────────────
// Thêm ref_type/ref_id/ref_key vào expenses để chống trùng bút toán lương.
// ADDITIVE — chỉ thêm cột nullable + index, không đụng dữ liệu hiện có.
function runSalaryExpenseRefMigration(db) {
  try {
    const migration = require('./migrations/085_salary_expense_ref');
    migration.up(db);
    log('[SALARY-EXPENSE] Migration 085 applied');
    return { success: true };
  } catch (e) {
    log('[SALARY-EXPENSE] Migration 085 error: ' + e.message);
    return { success: false, error: e.message };
  }
}

// ── Nhắc khuyến mãi cuối tháng (086) ──────────────────────────────────────────
// Cột số liệu promo nullable trên debt_notification_jobs + settings promo_reminder_*.
// ADDITIVE — mặc định tắt tới khi BeerZaloHub có template PROMO_REMINDER.
function runPromoReminderNotificationMigration(db) {
  try {
    const migration = require('./migrations/086_promo_reminder_notification');
    migration.up(db);
    log('[PROMO-REMINDER] Migration 086 applied');
    return { success: true };
  } catch (e) {
    log('[PROMO-REMINDER] Migration 086 error: ' + e.message);
    return { success: false, error: e.message };
  }
}

// ── Gỡ kênh cũ khỏi cấu hình runtime (087) ───────────────────────────────────
function runRemoveOmnicallChainMigration(db) {
  try {
    const migration = require('./migrations/087_remove_omicall_chain');
    migration.up(db);
    log('[OMNICALL-REMOVE] Migration 087 applied');
    return { success: true };
  } catch (e) {
    log('[OMNICALL-REMOVE] Migration 087 error: ' + e.message);
    return { success: false, error: e.message };
  }
}

// ── Gỡ BeerPOS Zalo Gateway khỏi cấu hình runtime (088) ──────────────────────
function runRemoveGatewayMigration(db) {
  try {
    const migration = require('./migrations/088_remove_beerpos_zalo_gateway');
    migration.up(db);
    log('[GATEWAY-REMOVE] Migration 088 applied');
    return { success: true };
  } catch (e) {
    log('[GATEWAY-REMOVE] Migration 088 error: ' + e.message);
    return { success: false, error: e.message };
  }
}

// ── Utility: Generate UUID ─────────────────────────────────────────────────────

function generateUUID() {
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, function(c) {
    const r = Math.random() * 16 | 0;
    const v = c === 'x' ? r : (r & 0x3 | 0x8);
    return v.toString(16);
  });
}

// ── Export ────────────────────────────────────────────────────────────────────

module.exports = {
  MIGRATION_VERSION,
  BUSINESS_FEATURES_VERSION,
  runMigrations,
  runBusinessFeaturesMigration,
  runDriverPortalMigration,
  runDriverStaffMigration,
  runDriverKegReceiptMigration,
  runDriverWorkDaysMigration,
  runDriverSalaryAdvanceMigration,
  runMissingBusinessTablesMigration,
  runDailyReportNotifyMigration,
  runAuditLogMigration,
  runDriverPushMigration,
  runZaloOauthMigration,
  runDebtManagementMigration,
  runDebtSaleCreditFlagMigration,
  runBusinessDayCutoffMigration,
  runAuditLogUnificationMigration,
  runDriverAttendanceMigration,
  runBusinessRegionsMigration,
  runSaleDispatchStatusMigration,
  runSaleRegionDispatchBackfillMigration,
  runSepayDebtSettlementMigration,
  runDebtZaloNotifyMigration,
  runSepayAutoPollMigration,
  runCustomerClosureMigration,
  runCustomerClosureDevicesMigration,
  runSalePreorderMigration,
  runSepaySmartMatchingMigration,
  runDeliveryReconciliationLockMigration,
  runDebtNotificationJobsMigration,
  runDriverCashCollectionsMigration,
  runDropDuplicateIndexesMigration,
  runPurgeOrphanNotificationJobsMigration,
  runBackfillRewardDeductionMigration,
  runPhase2kNotificationJobColumnsMigration,
  runAddMappingIdToCustomerGroupsMigration,
  runBackfillPhase2kNotificationJobEventDataMigration,
  runStaffBankPayoutMigration,
  runKegReconciliationMigration,
  runKegReconciliationHardeningMigration,
  runKegLossNotificationMigration,
  runPromoProgramsMigration,
  runSepayInvoiceReferenceMigration,
  runLandingLeadsOpsAlertsMigration,
  runSalaryExpenseRefMigration,
  runPromoReminderNotificationMigration,
  runRemoveOmnicallChainMigration,
  runRemoveGatewayMigration,
  generateUUID,
  getCurrentVersion,
  setVersion,
};
