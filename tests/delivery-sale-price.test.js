/**
 * TEST HỒI QUY — Giá riêng của khách không bị mất khi sửa đơn từ panel giao hàng
 * ─────────────────────────────────────────────────────────────────────────────
 * LỖI THỰC TẾ:
 *   Panel giao hàng cho tài xế sửa số lượng rồi gửi PUT /api/driver/sales/:id
 *   với `price: src.price`. Nhưng `detail.items` là `delivery_record_items` —
 *   bảng này KHÔNG có cột giá → `price` luôn undefined → server rơi về giá
 *   niêm yết `products.sell_price`, làm MẤT giá riêng của khách (bảng `prices`)
 *   và lệch tổng đơn / lợi nhuận / công nợ / thống kê tháng.
 *
 * → Test khóa hành vi: `DeliveryService.getById()` phải trả kèm `sale_price`
 *   là giá THỰC TẾ của dòng trong `sale_items`, để panel gửi lại đúng giá.
 */
process.env.NODE_ENV = 'test';

const db = require('../database');
const DeliveryService = require('../src/services/DeliveryService');
const { vietnamToday } = require('./helpers/vietnamDate');

jest.setTimeout(25000);

let seq = 0;
function uniq(prefix) {
  seq += 1;
  return prefix + '_' + Date.now() + '_' + seq;
}

const createdCustomers = [];
const createdSales = [];
const createdDeliveries = [];
const createdProducts = [];

function makeProduct(name, type, sellPrice) {
  const info = db
    .prepare(
      `INSERT INTO products (name, slug, type, sell_price, cost_price, stock, created_at, updated_at)
       VALUES (?, ?, ?, ?, 0, 1000, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
    )
    .run(name, uniq('slug'), type || 'keg', sellPrice || 0);
  createdProducts.push(info.lastInsertRowid);
  return info.lastInsertRowid;
}

function makeCustomer(name, kegBalance) {
  const info = db
    .prepare(
      `INSERT INTO customers (name, phone, debt, archived, keg_balance, created_at, updated_at)
       VALUES (?, '', 0, 0, ?, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
    )
    .run(name, kegBalance || 0);
  createdCustomers.push(info.lastInsertRowid);
  return info.lastInsertRowid;
}

function makeSale(customerId, driverUsername, deliverKegs) {
  const info = db
    .prepare(
      `INSERT INTO sales (date, type, customer_id, driver_username, total, profit,
                          deliver_kegs, return_kegs, payment_status, delivery_status,
                          created_at, updated_at)
       VALUES (?, 'sale', ?, ?, 0, 0, ?, 0, 'unpaid', 'PENDING',
               CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
    )
    .run(vietnamToday(), customerId, driverUsername, deliverKegs || 0);
  createdSales.push(info.lastInsertRowid);
  return info.lastInsertRowid;
}

function addSaleItem(saleId, productId, quantity, price) {
  db.prepare(
    `INSERT INTO sale_items (sale_id, product_id, product_slug, quantity, price,
                             cost_price, profit, price_at_time, paid_quantity,
                             reward_quantity, delivered_quantity)
     VALUES (?, ?, ?, ?, ?, 0, 0, ?, ?, 0, ?)`
  ).run(saleId, productId, uniq('slug'), quantity, price, price, quantity, quantity);
}

function makeDelivery(saleId, customerId, driverUsername) {
  const info = db
    .prepare(
      `INSERT INTO delivery_records (sale_id, customer_id, driver_username, status,
                                     scheduled_date, expected_kegs, collected_kegs,
                                     created_at, updated_at)
       VALUES (?, ?, ?, 'PENDING', ?, 0, 0, CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)`
    )
    .run(saleId, customerId, driverUsername, vietnamToday());
  createdDeliveries.push(info.lastInsertRowid);
  return info.lastInsertRowid;
}

function addDeliveryItem(deliveryId, productId, name, expected) {
  db.prepare(
    `INSERT INTO delivery_record_items
       (delivery_id, product_id, product_name, expected_quantity, delivered_quantity)
     VALUES (?, ?, ?, ?, 0)`
  ).run(deliveryId, productId, name, expected);
}

afterAll(() => {
  createdDeliveries.forEach((id) => {
    try { db.prepare('DELETE FROM delivery_events WHERE delivery_id = ?').run(id); } catch (_) {}
    try { db.prepare('DELETE FROM delivery_record_items WHERE delivery_id = ?').run(id); } catch (_) {}
    try { db.prepare('DELETE FROM delivery_records WHERE id = ?').run(id); } catch (_) {}
  });
  createdSales.forEach((id) => {
    try { db.prepare('DELETE FROM sale_items WHERE sale_id = ?').run(id); } catch (_) {}
    try { db.prepare('DELETE FROM sales WHERE id = ?').run(id); } catch (_) {}
  });
  createdProducts.forEach((id) => {
    try { db.prepare('DELETE FROM products WHERE id = ?').run(id); } catch (_) {}
  });
  createdCustomers.forEach((id) => {
    try { db.prepare('DELETE FROM customers WHERE id = ?').run(id); } catch (_) {}
  });
});

describe('DeliveryService.getById — trả kèm giá thực tế của đơn', () => {
  it('sale_price = giá riêng của khách (KHÔNG phải giá niêm yết)', () => {
    const driver = uniq('__PRICE_DRV');
    const productId = makeProduct(uniq('Bia A'), 'keg', 100000);
    const customerId = makeCustomer(uniq('__PRICE_C'), 10);
    const saleId = makeSale(customerId, driver, 5);
    // Giá riêng của khách thấp hơn giá niêm yết.
    addSaleItem(saleId, productId, 5, 85000);
    const deliveryId = makeDelivery(saleId, customerId, driver);
    addDeliveryItem(deliveryId, productId, 'Bia A', 5);

    const detail = DeliveryService.getById(deliveryId, driver);

    expect(detail).toBeTruthy();
    expect(detail.items).toHaveLength(1);
    expect(detail.items[0].sale_price).toBe(85000);
  });

  it('1 sản phẩm có 2 dòng (bán + thưởng giá 0) → KHÔNG nhân đôi dòng', () => {
    const driver = uniq('__PRICE2_DRV');
    const productId = makeProduct(uniq('Bia B'), 'keg', 100000);
    const customerId = makeCustomer(uniq('__PRICE2_C'), 10);
    const saleId = makeSale(customerId, driver, 4);
    addSaleItem(saleId, productId, 3, 90000);
    addSaleItem(saleId, productId, 1, 0); // dòng thưởng
    const deliveryId = makeDelivery(saleId, customerId, driver);
    addDeliveryItem(deliveryId, productId, 'Bia B', 4);

    const detail = DeliveryService.getById(deliveryId, driver);

    expect(detail.items).toHaveLength(1);
    // MAX(price) bỏ qua dòng thưởng giá 0.
    expect(detail.items[0].sale_price).toBe(90000);
  });

  it('sản phẩm PET cũng có sale_price (dùng khi sửa đơn)', () => {
    const driver = uniq('__PRICE3_DRV');
    const productId = makeProduct(uniq('Chai PET'), 'pet', 20000);
    const customerId = makeCustomer(uniq('__PRICE3_C'), 0);
    const saleId = makeSale(customerId, driver, 0);
    addSaleItem(saleId, productId, 10, 18000);
    const deliveryId = makeDelivery(saleId, customerId, driver);
    addDeliveryItem(deliveryId, productId, 'Chai PET', 10);

    const detail = DeliveryService.getById(deliveryId, driver);

    expect(detail.items[0].product_type).toBe('pet');
    expect(detail.items[0].sale_price).toBe(18000);
  });

  it('không có dòng trong sale_items → sale_price = null (panel sẽ chặn sửa)', () => {
    const driver = uniq('__PRICE4_DRV');
    const productId = makeProduct(uniq('Bia C'), 'keg', 100000);
    const customerId = makeCustomer(uniq('__PRICE4_C'), 10);
    const saleId = makeSale(customerId, driver, 2);
    const deliveryId = makeDelivery(saleId, customerId, driver);
    addDeliveryItem(deliveryId, productId, 'Bia C', 2);

    const detail = DeliveryService.getById(deliveryId, driver);

    expect(detail.items[0].sale_price).toBeNull();
  });
});

// ═══════════════════════════════════════════════════════════════════════════
// Panel giao hàng: gửi đúng giá và KHÔNG sửa đơn khi thiếu giá
// ═══════════════════════════════════════════════════════════════════════════
describe('Panel giao hàng — payload sửa đơn', () => {
  const fs = require('fs');
  const path = require('path');
  const html = fs.readFileSync(
    path.join(__dirname, '../views/driver/delivery.html'),
    'utf8'
  );

  it('gửi giá thực tế của đơn (sale_price), KHÔNG dùng src.price', () => {
    expect(html).toMatch(/price:\s*src\.sale_price/);
    expect(html).not.toMatch(/price:\s*src\.price\b/);
  });

  it('thiếu giá → chặn sửa đơn thay vì ghi giá niêm yết', () => {
    expect(html).toMatch(/missingPrice/);
    expect(html).toMatch(/Không lấy được giá của đơn/);
  });
});
