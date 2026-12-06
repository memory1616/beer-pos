/**
 * Sync Guard — whitelist entity cung dia cho dong bo offline (BP-SEC-04, P0)
 * -----------------------------------------------------------------------------
 * ## Root cause
 *
 * `routes/api/sync.js` noi suy ten bang tu input cua user:
 *
 *     const tableName = ENTITY_TO_TABLE[entity] || (entity + 's');
 *     db.prepare(`SELECT updated_at FROM ${tableName} WHERE id = ?`).get(id);
 *
 * `ENTITY_TO_TABLE` chi chua ~10 key, nhung fallback `entity + 's'` khien
 * BAT KY chuoi nao khop pattern trong danh sach entity hop le deu noi truc tiep
 * vao SQL. `/api/sync/push` ho con khong validate entity → gap hoan toan.
 *
 * ## Fix
 *
 * Whitelist CUNG DIA:
 *   - danh sach entity duoc phep la hang so (compile-time);
 *   - `resolveSyncTable(entity)` tra ten bang hoac `null`;
 *   - KHONG co fallback nao. Khong entity trong danh sach → `null` → reject.
 *
 * Ket qua: user input KHONG BAO GIO chua duoi lenh SQL.
 *
 * ## Anh huong len nghiep vu
 *
 * Chi nhung entity duoc phep moi ghi qua kenh sync. Cac entity khac
 * (`purchase`, `device`, `price`, ...) khong bao gio nam trong danh sach sync
 * truoc day va cung khong nam trong danh sach moi → hanh vi giu nguyen.
 */

/**
 * Entity duoc phep trong kenh dong bo offline.
 *
 * - `customer`  → customers
 * - `product`   → products
 * - `sale`      → sales
 * - `expense`   → expenses
 * - `payment`   → payments
 * - `keg_transaction` → keg_transactions_log
 */
const ALLOWED_SYNC_ENTITIES = Object.freeze([
  'customer',
  'product',
  'sale',
  'expense',
  'payment',
  'keg_transaction'
]);

/**
 * Entity → bang tuong ung. Chi dung cho entity da nam trong whitelist.
 */
const SYNC_ENTITY_TO_TABLE = Object.freeze({
  customer: 'customers',
  product: 'products',
  sale: 'sales',
  expense: 'expenses',
  payment: 'payments',
  keg_transaction: 'keg_transactions_log'
});

/**
 * @param {*} entity
 * @returns {boolean}
 */
function isAllowedSyncEntity(entity) {
  if (typeof entity !== 'string') return false;
  return Object.prototype.hasOwnProperty.call(SYNC_ENTITY_TO_TABLE, entity);
}

/**
 * Resolve ten bang tuong ung cho entity.
 *
 * @param {*} entity
 * @returns {string|null} ten bang hop le, hoac `null` neu entity khong hop le
 */
function resolveSyncTable(entity) {
  if (!isAllowedSyncEntity(entity)) return null;
  return SYNC_ENTITY_TO_TABLE[entity];
}

module.exports = {
  ALLOWED_SYNC_ENTITIES,
  SYNC_ENTITY_TO_TABLE,
  isAllowedSyncEntity,
  resolveSyncTable
};
