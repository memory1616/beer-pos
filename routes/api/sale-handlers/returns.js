'use strict';
const {
  PAID_QUANTITY_SQL,
  db,
  logger,
  syncKegInventory,
  DebtService,
  PromotionService,
  updateCustomerKegBalance,
  deleteSaleRestoringInventory,
  socketServer,
  AuditService,
  RegionService,
  PreOrderSQL,
  profitCalc
} = require('./shared');

function register_post_replacement(router) {
// POST /api/sales/replacement - Đổi bia lỗi (xuất bù, không tính tiền)
// gift=true: toàn bộ số lượng là tặng uống thử → trừ stock + cộng vỏ keg vào kho vỏ rỗng ngay
router.post('/replacement', (req, res) => {
  const { customer_id, product_id, quantity, reason, gift, giftGuestName } = req.body;
  logger.info('[replacement] request', { customer_id, product_id, quantity, isGift: !!gift });

  // driverUsername: set bởi Driver Portal (forward từ driverSale.js) để
  // đơn đổi lỗi của tài xế xuất hiện ngay trong "ĐƠN GẦN ĐÂY".
  let driverUsername =
    typeof req.body?.driverUsername === 'string' && req.body.driverUsername.trim()
      ? req.body.driverUsername.trim()
      : null;

  // ── TỰ ĐỘNG ĐIỀU PHỐ THEO KHU VỰC ───────────────────────────────────
  // Đơn đổi bia lỗi cũng cần tài xế phụ trách khu vực của khách để theo
  // dõi việc giao bù. Ưu tiên tài xế được chỉ định tường minh.
  let replacementRegion = null;
  if (!driverUsername && customer_id) {
    replacementRegion = RegionService.autoDispatchForCustomer(customer_id);
    if (replacementRegion.driverUsername) {
      driverUsername = replacementRegion.driverUsername;
    }
  }

  if (!product_id || !quantity || quantity <= 0) {
    return res.status(400).json({ error: 'Thiếu thông tin cần thiết' });
  }

  const isGift = !!gift;
  const isGuest = !customer_id;

  if (!isGift && isGuest) {
    return res.status(400).json({ error: 'Vui lòng chọn khách hàng' });
  }

  try {
    const product = db.prepare('SELECT * FROM products WHERE id = ?').get(product_id);
    logger.info('[replacement] product found', { productId: product?.id, name: product?.name });
    if (!product) {
      return res.status(400).json({ error: 'Không tìm thấy sản phẩm' });
    }

    // Lấy tên khách hàng từ database
    let customerName = null;
    if (customer_id) {
      const customer = db.prepare('SELECT name FROM customers WHERE id = ?').get(customer_id);
      customerName = customer?.name || null;
    } else if (isGift && giftGuestName) {
      customerName = giftGuestName;
    }

    const note = isGift
      ? `${reason || 'Bia hư'} — 🎁 Tặng uống thử`
      : reason || 'Đổi bia lỗi';

    const doReplacement = db.transaction(() => {
      const createdOn = db.getVietnamDateStr();
      const saleDate = db.getBusinessDateStr();
      const replacementDispatchStatus = RegionService.computeDispatchStatus({
        driverUsername,
        autoDispatch: replacementRegion,
        explicitDriver: !!driverUsername && !replacementRegion?.driverUsername,
      });
      const replacementProfit = profitCalc.computeLineProfit({
        price: 0, cost_price: product.cost_price || 0,
        paidQuantity: 0, deliveredQuantity: quantity, quantity,
      });
      const result = db.prepare(`
        INSERT INTO sales (customer_id, total, profit, type, note, date, created_on, driver_username,
                           region_id, region_name, region_driver_username, dispatch_status)
        VALUES (?, 0, ?, 'replacement', ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        customer_id || null,
        replacementProfit,
        note,
        saleDate,
        createdOn,
        driverUsername,
        replacementRegion ? replacementRegion.regionId : null,
        replacementRegion ? replacementRegion.regionName : null,
        driverUsername || (replacementRegion ? replacementRegion.driverUsername : null),
        replacementDispatchStatus
      );
      const saleId = result.lastInsertRowid;
      logger.info('[replacement] sale inserted', { saleId });

      db.prepare(`
        INSERT INTO sale_items (sale_id, product_id, quantity, price, cost_price, profit, paid_quantity, reward_quantity, delivered_quantity)
        VALUES (?, ?, ?, 0, ?, ?, 0, ?, ?)
      `).run(saleId, product_id, quantity, product.cost_price, replacementProfit, quantity, quantity);

      db.prepare('UPDATE products SET stock = stock - ? WHERE id = ?').run(quantity, product_id);

      // Cộng vỏ bình vào kho vỏ rỗng (khách mang vỏ lại)
      // ⚠️ CHỈ sản phẩm bình (keg) mới có vỏ bình. Bia chai nhựa (pet) / hộp
      //    (box) KHÔNG được cộng vào kho vỏ keg (lỗi 2026-12-11: đổi bia PET
      //    bị tính là vỏ keg). Xem tests/pet-not-counted-as-keg.test.js.
      if (product.type === 'keg') {
        const stats = db.prepare('SELECT empty_collected FROM keg_stats WHERE id = 1').get();
        const newEmpty = (stats?.empty_collected || 0) + quantity;
        db.prepare('UPDATE keg_stats SET empty_collected = ? WHERE id = 1').run(newEmpty);
        AuditService.logKeg({
          type: isGift ? 'gift' : 'replacement',
          quantity,
          exchanged: quantity,
          purchased: 0,
          customerId: customer_id || null,
          customerName,
          inventoryAfter: product.stock - quantity,
          emptyAfter: newEmpty,
          holdingAfter: 0,
          note,
          req,
        });
      }

      return saleId;
    });

    const saleId = doReplacement();
    logger.info('[replacement] transaction done', { saleId });

    // syncKegInventory MUST be outside transaction to avoid rollback on failure
    try {
      syncKegInventory();
    } catch (syncErr) {
      logger.error('syncKegInventory failed after replacement', { error: syncErr.message, saleId });
    }

    socketServer.emitInventoryUpdated();
    socketServer.emitReportUpdated({ reason: 'replacement', saleId });

    const message = isGift
      ? `Đã đổi ${quantity} bia + tặng uống thử — vỏ keg đã vào kho vỏ rỗng`
      : `Đã đổi ${quantity} bia lỗi cho khách — vỏ đổi đã vào kho vỏ rỗng`;

    logger.info('[replacement] success', { saleId, message });
    res.json({ success: true, id: saleId, message });
  } catch (err) {
    logger.error('Create replacement error', { error: err.message, stack: err.stack });
    res.status(500).json({ error: 'Tạo đơn đổi bia thất bại: ' + err.message });
  }
});

}

function register_post_id_return(router) {
// POST /api/sales/:id/return - Trả hàng (hoàn tiền, hoàn kho, điều chỉnh vỏ)
router.post('/:id/return', (req, res) => {
  const saleId = req.params.id;
  const { returnType = 'stock_return', reason, addToInventory = true } = req.body; // 'stock_return' hoặc 'damage_return'
  
  try {
    // Lấy thông tin hóa đơn
    const sale = db.prepare('SELECT * FROM sales WHERE id = ?').get(saleId);
    if (!sale) return res.status(404).json({ error: 'Không tìm thấy hóa đơn' });
    
    // Kiểm tra nếu đã trả hàng rồi
    if (sale.status === 'returned') {
      return res.status(400).json({ error: 'Hóa đơn này đã được trả hàng' });
    }
    
    // Lấy chi tiết sản phẩm trong hóa đơn
    const items = db.prepare('SELECT * FROM sale_items WHERE sale_id = ?').all(saleId);
    
    
    if (returnType === 'stock_return') {
      // Trả lại kho - cộng lại tồn kho sản phẩm
      const stmtRestoreStock = db.prepare('UPDATE products SET stock = stock + ? WHERE id = ?');
      const stmtCustomerName = db.prepare('SELECT name FROM customers WHERE id = ?');
      for (const item of items) {
        // Hoàn kho theo số lượng GIAO thực tế (gồm phần thưởng đã giao), không phải quantity đặt.
        const deliveredQty = profitCalc.deliveredQuantityOf(item);
        stmtRestoreStock.run(deliveredQty, item.product_id);
        // Audit log — product stock returned
        const customerName = sale.customer_id
          ? (stmtCustomerName.get(sale.customer_id) || {}).name
          : null;
        AuditService.logStock({
          productId: item.product_id,
          type: 'restore',
          quantity: deliveredQty,
          reason: 'return',
          refId: saleId,
          refType: 'sale',
          customerName,
          note: 'Trả hàng hoàn kho',
          req,
        });
      }
    } else if (returnType === 'damage_return') {
      // Bia lỗi - ghi nhận vào bảng hàng lỗi, không cộng kho
      //
      // ⚠️ BUG FIX (2026-11-25): `totalReturnProfit` TRƯỚC đây được cộng ở đây
      // nhưng CHƯA BAO GIỜ khai báo trong handler này (biến cùng tên chỉ tồn
      // tại ở handler `POST /:id/return-items`) → ReferenceError → API trả 500
      // mỗi lần trả bia lỗi, dù DB đã cập nhật stock/damaged.
      //
      // Handler này set `profit = 0` cho đơn (xem UPDATE sales bên dưới) nên
      // lợi nhuận hàng lỗi không cần cộng dồn — chỉ cần ghi nhận kho lỗi.
      for (const item of items) {
        const deliveredQty = profitCalc.deliveredQuantityOf(item);
        db.prepare('UPDATE products SET damaged_stock = damaged_stock + ? WHERE id = ?').run(deliveredQty, item.product_id);
        db.prepare('INSERT INTO damaged_products (product_id, quantity, reason) VALUES (?, ?, ?)').run(
          item.product_id, deliveredQty, reason || 'Bia lỗi/hư'
        );
      }
    }
    
    // Cập nhật số vỏ: khách trả lại vỏ đã giao, thu hồi vỏ đã thu trước đó
    const deliverKegs = sale.deliver_kegs || 0;
    const returnKegs = sale.return_kegs || 0;
    
    // Cập nhật tồn kho vỏ của khách hàng nếu có
    if (sale.customer_id) {
      const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(sale.customer_id);
      if (customer) {
        // Trừ đi số vỏ đã giao, cộng lại số vỏ đã thu
        updateCustomerKegBalance(sale.customer_id, -deliverKegs, returnKegs);
      }
    }
    
    // THÊM MỚI: Cộng vỏ vào kho vỏ rỗng nếu addToInventory = true
    let inventoryBalance = null;
    if (addToInventory && deliverKegs > 0) {
      // Lấy số vỏ rỗng hiện tại từ keg_stats
      const stats = db.prepare('SELECT empty_collected FROM keg_stats WHERE id = 1').get();
      const newEmpty = (stats?.empty_collected || 0) + deliverKegs;
      
      // Cập nhật kho vỏ rỗng
      db.prepare('UPDATE keg_stats SET empty_collected = ?, updated_at = CURRENT_TIMESTAMP WHERE id = 1').run(newEmpty);
      
      // Ghi log kho vỏ
        AuditService.logKeg({
          type: 'collect_return',
          quantity: deliverKegs,
          inventoryAfter: 0,
          emptyAfter: newEmpty,
          holdingAfter: 0,
          note: reason || 'Thu vỏ từ đơn trả hàng',
          req,
        });

        inventoryBalance = newEmpty;
    }
    
    // Cập nhật trạng thái hóa đơn với loại return (bao gồm cập nhật lợi nhuận)
    db.prepare("UPDATE sales SET status = 'returned', type = ?, total = 0, profit = 0, returned_amount = COALESCE(returned_amount, 0) + ?, returned_profit = COALESCE(returned_profit, 0) + ? WHERE id = ?")
      .run(returnType, sale.total || 0, sale.profit || 0, saleId);
    db.prepare('UPDATE sale_items SET profit = 0 WHERE sale_id = ?').run(saleId);

    socketServer.emitInventoryUpdated();
    socketServer.emitReportUpdated({ reason: 'sale_return', saleId });
    res.json({
      success: true,
      message: returnType === 'stock_return' ? 'Đã trả hàng (trả lại kho)' : 'Đã ghi nhận bia lỗi',
      returnedAmount: sale.total,
      returnedItems: items.length,
      returnedKegs: deliverKegs,
      returnType,
      inventoryBalance
    });
  } catch (err) {
    logger.error('Create replacement error', { error: err.message });
    res.status(500).json({ error: 'Trả hàng thất bại' });
  }
});

}

function register_post_id_return_items(router) {
// POST /api/sales/:id/return-items - Trả một phần hàng (chọn sản phẩm và số lượng)
router.post('/:id/return-items', (req, res) => {
  const saleId = req.params.id;
  const { items: returnItems, returnType = 'stock_return', reason, addToInventory = true } = req.body;
  
  if (!returnItems || !Array.isArray(returnItems) || returnItems.length === 0) {
    return res.status(400).json({ error: 'Danh sách sản phẩm trống' });
  }
  
  try {
    // Lấy thông tin hóa đơn
    const sale = db.prepare('SELECT * FROM sales WHERE id = ?').get(saleId);
    if (!sale) return res.status(404).json({ error: 'Không tìm thấy hóa đơn' });
    
    // Lấy chi tiết sản phẩm trong hóa đơn
    const saleItems = db.prepare('SELECT * FROM sale_items WHERE sale_id = ?').all(saleId);
    
    let totalReturnAmount = 0;
    let totalReturnQty = 0;
    let returnedKegs = 0;

    const stmtProductType = db.prepare('SELECT type FROM products WHERE id = ?');
    const stmtStockIn = db.prepare('UPDATE products SET stock = stock + ? WHERE id = ?');
    const stmtCustomerName = db.prepare('SELECT name FROM customers WHERE id = ?');
    // Validate trước khi mutate: chặn trả vượt số còn lại (đã trả các lần trước)
    // và gom theo productId để một request không trả trùng lặp vượt giới hạn.
    const requestedByProduct = {};
    for (const returnItem of returnItems) {
      const qty = Number(returnItem.quantity) || 0;
      if (!(qty > 0)) return res.status(400).json({ error: 'Số lượng trả phải lớn hơn 0' });
      const key = String(returnItem.productId);
      requestedByProduct[key] = (requestedByProduct[key] || 0) + qty;
    }
    // Số đã trả trước đó theo từng dòng không được lưu riêng; suy từ
    // returned_quantity/profit cấp đơn không đủ theo dòng, nên dùng giới hạn
    // cứng theo delivered còn lại ước tính từ profit đã bị trừ là không đáng tin.
    // Thay vào đó chặn dựa trên tổng đã hoàn thành tiền: nếu đơn đã trả một phần
    // trước đó, số còn trả được tính bằng delivered - (phần đã trả suy từ
    // returned_amount/price) — chỉ áp dụng khi giá > 0. Đơn giản và an toàn:
    // từ chối khi tổng lũy kế vượt quantity gốc.
    const alreadyReturnedQtyByProduct = {};
    // Không có ledger theo dòng: dùng returned_quantity tổng để chặn tổng thể
    // ở bước cuối (xem dưới). Validate từng dòng theo quantity gốc tại đây.
    for (const returnItem of returnItems) {
      const { productId, quantity } = returnItem;
      const saleItem = saleItems.find(si => si.product_id === productId);
      if (!saleItem) {
        return res.status(400).json({ error: 'Sản phẩm không có trong hóa đơn' });
      }
      const maxQty = profitCalc.deliveredQuantityOf(saleItem);
      if (requestedByProduct[String(productId)] > maxQty) {
        return res.status(400).json({ error: `Số lượng trả (${requestedByProduct[String(productId)]}) vượt quá số lượng đã giao (${maxQty})` });
      }
    }
    const requestedTotalQty = Object.values(requestedByProduct).reduce((s, q) => s + q, 0);
    if ((sale.returned_quantity || 0) + requestedTotalQty > saleItems.reduce((s, si) => s + profitCalc.deliveredQuantityOf(si), 0)) {
      return res.status(400).json({ error: 'Số lượng trả lũy kế vượt quá số lượng đã giao của đơn' });
    }

    for (const returnItem of returnItems) {
      const { productId, quantity } = returnItem;
      
      // Tìm sản phẩm trong hóa đơn
      const saleItem = saleItems.find(si => si.product_id === productId);
      if (!saleItem) {
        return res.status(400).json({ error: 'Sản phẩm không có trong hóa đơn' });
      }
      
      const itemAmount = saleItem.price * quantity;
      totalReturnAmount += itemAmount;
      totalReturnQty += quantity;
      // Sổ vỏ CHỈ tính sản phẩm bình (keg) — bia chai nhựa (pet) / hộp (box)
      // không có vỏ bình. Trước đây cộng mọi loại → trả PET vẫn cộng khống vỏ
      // keg vào kho và trừ khống tồn vỏ của khách
      // (xem tests/pet-not-counted-as-keg.test.js).
      const productType = stmtProductType.get(productId);
      if (productType?.type === 'keg') {
        returnedKegs += quantity;
      }
      
      // Xử lý kho tùy loại return
      if (returnType === 'stock_return') {
        // Trả lại kho - cộng lại tồn kho
        stmtStockIn.run(quantity, productId);
        // Audit log — partial return
        const customerName = sale.customer_id
          ? (stmtCustomerName.get(sale.customer_id) || {}).name
          : null;
        AuditService.logStock({
          productId: productId,
          type: 'restore',
          quantity: quantity,
          reason: 'return',
          refId: saleId,
          refType: 'sale',
          customerName,
          note: 'Trả hàng một phần hoàn kho',
          req,
        });
      } else if (returnType === 'damage_return') {
        // Bia lỗi - ghi nhận vào bảng hàng lỗi
        db.prepare('UPDATE products SET damaged_stock = damaged_stock + ? WHERE id = ?').run(quantity, productId);
        db.prepare('INSERT INTO damaged_products (product_id, quantity, reason) VALUES (?, ?, ?)').run(
          productId, quantity, reason || 'Bia lỗi/hư'
        );
      }
    }
    
    // Số vỏ = đúng số bình (keg) được trả, KHÔNG suy theo tỷ lệ trên tổng số
    // lượng mọi loại sản phẩm (PET trước đây làm phồng số vỏ).
    // Cập nhật tồn kho vỏ của khách hàng
    if (sale.customer_id && returnedKegs > 0) {
      const customer = db.prepare('SELECT * FROM customers WHERE id = ?').get(sale.customer_id);
      if (customer) {
        updateCustomerKegBalance(sale.customer_id, 0, returnedKegs);
      }
    }
    
    // THÊM MỚI: Cộng vỏ vào kho vỏ rỗng nếu addToInventory = true
    let inventoryBalance = null;
    if (addToInventory && returnedKegs > 0) {
      // Lấy số vỏ rỗng hiện tại từ keg_stats
      const stats = db.prepare('SELECT empty_collected FROM keg_stats WHERE id = 1').get();
      const newEmpty = (stats?.empty_collected || 0) + returnedKegs;
      
      // Cập nhật kho vỏ rỗng
      db.prepare('UPDATE keg_stats SET empty_collected = ?, updated_at = CURRENT_TIMESTAMP WHERE id = 1').run(newEmpty);
      
      // Ghi log kho vỏ
      AuditService.logKeg({
        type: 'collect_return',
        quantity: returnedKegs,
        inventoryAfter: 0,
        emptyAfter: newEmpty,
        holdingAfter: 0,
        note: reason || 'Thu vỏ từ đơn trả hàng',
        req,
      });

      inventoryBalance = newEmpty;
    }
    
    // Cập nhật hóa đơn gốc: trừ tiền, trừ lợi nhuận và đánh dấu có partial return
    const currentReturnAmount = sale.returned_amount || 0;
    const currentReturnQty = sale.returned_quantity || 0;
    const currentReturnProfit = sale.returned_profit || 0;
    
    // Tính lợi nhuận của hàng trả theo số đã giao thực tế và trừ luôn vào
    // sale_items.profit để SUM(si.profit) khớp sales.profit sau khi trả.
    let totalReturnProfit = 0;
    const returnProfitByItemId = {};
    for (const [pid, qty] of Object.entries(requestedByProduct)) {
      const saleItem = saleItems.find(si => String(si.product_id) === pid);
      if (!saleItem) continue;
      const delivered = profitCalc.deliveredQuantityOf(saleItem);
      const ratio = delivered > 0 ? qty / delivered : 0;
      const itemReturnProfit = (saleItem.profit || 0) * ratio;
      returnProfitByItemId[saleItem.id] = itemReturnProfit;
      totalReturnProfit += itemReturnProfit;
    }
    for (const [itemId, rp] of Object.entries(returnProfitByItemId)) {
      db.prepare('UPDATE sale_items SET profit = profit - ? WHERE id = ?').run(rp, itemId);
    }
    
    db.prepare(`
      UPDATE sales 
      SET total = total - ?, 
          profit = profit - ?,
          returned_amount = ?,
          returned_quantity = ?,
          returned_profit = ?,
          status = CASE WHEN (returned_amount + ?) >= total THEN 'returned' ELSE status END
      WHERE id = ?
    `).run(
      totalReturnAmount, 
      totalReturnProfit,
      currentReturnAmount + totalReturnAmount, 
      currentReturnQty + totalReturnQty,
      currentReturnProfit + totalReturnProfit,
      totalReturnAmount, 
      saleId
    );

    socketServer.emitInventoryUpdated();
    socketServer.emitReportUpdated({ reason: 'partial_return', saleId });
    res.json({
      success: true,
      message: returnType === 'stock_return' ? 'Đã trả hàng (trả lại kho)' : 'Đã ghi nhận bia lỗi',
      returnedAmount: totalReturnAmount,
      returnedQuantity: totalReturnQty,
      returnedKegs,
      inventoryBalance
    });
  } catch (err) {
    logger.error('Create replacement error', { error: err.message });
    res.status(500).json({ error: 'Trả hàng thất bại: ' + err.message });
  }
});

}

function register_delete_id(router) {
// GET /api/export - Backup: full export of all sales and sale_items
// DELETE /api/sales/:id - Xóa hóa đơn và hoàn kho (SOFT-DELETE)
router.delete('/:id', (req, res) => {
  const saleId = req.params.id;
  logger.info('[ORDER DELETE] 🚀 DELETE /api/sales/' + saleId + ' called');

  try {
    const result = deleteSaleRestoringInventory(saleId);

    if (!result.ok) {
      if (result.code === 'not_found') {
        logger.info('[ORDER DELETE] ❌ Sale not found:', saleId);
        return res.status(404).json({ error: 'Không tìm thấy hóa đơn' });
      }
      if (result.code === 'already_deleted') {
        logger.info('[ORDER DELETE] ⚠️ Sale already deleted:', saleId);
        return res.status(400).json({ error: 'Hóa đơn đã được xóa trước đó' });
      }
      if (result.code === 'returned') {
        logger.info('[ORDER DELETE] ⚠️ Sale already returned:', saleId);
        return res.status(400).json({ error: 'Hóa đơn đã được trả hàng trước đó' });
      }
      if (result.code === 'transaction_failed') {
        logger.info('[ORDER DELETE] ❌ Transaction failed:', saleId);
        return res.status(500).json({ error: 'Xóa hóa đơn thất bại - transaction error' });
      }
      return res.status(500).json({ error: 'Xóa hóa đơn thất bại' });
    }

    // ── Hoàn công nợ nếu đơn có ghi nợ ──────────────────────
    // SỔ CÔNG NỢ: tạo bút toán REVERSAL (KHÔNG xoá bút toán gốc).
    const saleBeforeDelete = db
      .prepare('SELECT customer_id FROM sales WHERE id = ?')
      .get(saleId);
    if (saleBeforeDelete && saleBeforeDelete.customer_id) {
      const debtResult = DebtService.reverseDebtForSale(parseInt(saleId, 10));
      if (debtResult.success && debtResult.refundedAmount > 0) {
        logger.info('[ORDER DELETE] Debt reversed for sale', saleId, ':', debtResult.refundedAmount);
        const io = req.app.get('io');
        if (io) {
          io.to('admin').emit('debt:updated', {
            customerId: saleBeforeDelete.customer_id,
            action: 'reversed',
            saleId: parseInt(saleId, 10),
            refundedAmount: debtResult.refundedAmount,
          });
        }
      }
    }

    // CRITICAL: Emit events để tất cả clients refresh
    logger.info('[ORDER DELETE] ✅ Emitting events after successful soft-delete');
    socketServer.emitOrderDeleted(parseInt(saleId, 10));
    socketServer.emitInventoryUpdated();
    socketServer.emitReportUpdated({ reason: 'sale_deleted', saleId: parseInt(saleId, 10) });

    res.json({ success: true, message: 'Đã xóa hóa đơn và hoàn kho', saleId: parseInt(saleId, 10) });
  } catch (err) {
    logger.error('Delete sale error', { error: err.message, stack: err.stack });
    res.status(500).json({ error: 'Xóa hóa đơn thất bại: ' + err.message });
  }
});

}

function register_post_id_restore(router) {
// POST /api/sales/:id/restore - Restore archived sale
router.post('/:id/restore', (req, res) => {
  const saleId = req.params.id;

  try {
    const sale = db.prepare('SELECT * FROM sales WHERE id = ? AND archived = 1').get(saleId);
    if (!sale) {
      return res.status(404).json({ error: 'Không tìm thấy hóa đơn đã xóa' });
    }

    // Restore archived sale
    db.prepare('UPDATE sales SET archived = 0 WHERE id = ?').run(saleId);

    // B9: Dọn phiếu giao "mồ" còn sót từ lần xoá trước.
    // Khi đơn bị xoá, `saleDelete.js` đã xoá delivery_records → nhưng với dữ
    // liệu cũ (trước khi có fix) thì dr còn tồn tại với status='DELIVERED'.
    // → Sau khi khôi phục, trang Giao hàng vẫn lọc đơn này đi (đơn KHÔNG hiện)
    // trong khi trang Admin ĐÃ hiện → LỆCH 2 TRANG.
    // Fix: xoá phiếu giao cũ + reset delivery_status của đơn.
    try {
      const drIds = db
        .prepare('SELECT id FROM delivery_records WHERE sale_id = ?')
        .all(saleId)
        .map((r) => r.id);
      const stmtDelDrItems = db.prepare('DELETE FROM delivery_record_items WHERE delivery_id = ?');
      const stmtDelDrEvents = db.prepare('DELETE FROM delivery_events WHERE delivery_id = ?');
      for (const drId of drIds) {
        stmtDelDrItems.run(drId);
        stmtDelDrEvents.run(drId);
      }
      if (drIds.length) {
        db.prepare('DELETE FROM delivery_records WHERE sale_id = ?').run(saleId);
      }
      db.prepare('UPDATE sales SET delivery_status = NULL WHERE id = ?').run(saleId);
      if (drIds.length) {
        logger.info('[Sales] Cleaned stale delivery_records on restore:', saleId, drIds.length);
      }
    } catch (drErr) {
      logger.error('[Sales] Clean delivery_records on restore error:', drErr.message);
    }

    // B8: Rebuild customer_monthly_stats sau khi restore để đảm bảo
    //     purchased_liters đồng bộ với sales.archived = 0.
    //     Không ghi đè reward_claimed (sync-volume đã có logic backup).
    if (sale.customer_id && sale.type === 'sale') {
      try {
        // ⚠️ Parse thẳng 'YYYY-MM-DD' (tháng nghiệp vụ của đơn), KHÔNG dùng
        //    new Date(...) vì phụ thuộc múi giờ máy chủ.
        const saleParts = String(sale.date || '').split('-');
        const year = Number(saleParts[0]);
        const month = Number(saleParts[1]);

        // Backup reward_claimed
        const backup = db.prepare(`
          SELECT customer_id, year, month, reward_claimed, reward_claimed_at,
                 reward_claimed_liters, reward_claimed_sale_id
          FROM customer_monthly_stats
          WHERE customer_id = ? AND year = ? AND month = ?
        `).get(sale.customer_id, year, month);

        // Xóa stats của tháng đó
        db.prepare(`
          DELETE FROM customer_monthly_stats
          WHERE customer_id = ? AND year = ? AND month = ?
        `).run(sale.customer_id, year, month);

        // Tính lại từ sales (chia vàng/đen bằng PromotionService.classifyBeer
        // để khớp đúng quy tắc với lúc tạo đơn / sync-volume).
        const rows = db.prepare(`
          SELECT p.name AS product_name, ${PAID_QUANTITY_SQL} AS quantity
          FROM sales s
          JOIN sale_items si ON si.sale_id = s.id
          JOIN products p ON p.id = si.product_id
          WHERE s.customer_id = ?
            AND s.archived = 0
            AND s.type = 'sale'
            AND si.price > 0
            AND p.type = 'keg'
            AND CAST(strftime('%Y', s.date) AS INTEGER) = ?
            AND CAST(strftime('%m', s.date) AS INTEGER) = ?
            AND ${PreOrderSQL.COUNTED_FILTER}
        `).all(sale.customer_id, year, month);

        let total = 0, yellow = 0, black = 0;
        for (const r of rows) {
          const q = Number(r.quantity) || 0;
          total += q;
          if (PromotionService.classifyBeer(r.product_name) === 'black') black += q;
          else yellow += q;
        }
        db.prepare(`
          INSERT INTO customer_monthly_stats (customer_id, year, month, purchased_liters, purchased_yellow_liters, purchased_black_liters)
          VALUES (?, ?, ?, ?, ?, ?)
        `).run(sale.customer_id, year, month, total, yellow, black);

        // Restore reward_claimed
        if (backup && backup.reward_claimed) {
          db.prepare(`
            UPDATE customer_monthly_stats SET
              reward_claimed = ?,
              reward_claimed_at = ?,
              reward_claimed_liters = ?,
              reward_claimed_sale_id = ?
            WHERE customer_id = ? AND year = ? AND month = ?
          `).run(
            backup.reward_claimed,
            backup.reward_claimed_at,
            backup.reward_claimed_liters,
            backup.reward_claimed_sale_id,
            sale.customer_id, year, month
          );
        }

        // Cập nhật customers.monthly_purchased_liters (bộ đếm THÁNG HIỆN TẠI)
        const nowParts = db.getVietnamDateStr().split('-');
        const isCurrentMonth = Number(nowParts[0]) === year && Number(nowParts[1]) === month;
        if (isCurrentMonth) {
          db.prepare('UPDATE customers SET monthly_purchased_liters = ? WHERE id = ?')
            .run(total, sale.customer_id);
        }

        logger.info('[Sales] Restored stats for customer', { saleId, customerId: sale.customer_id, year, month, total, yellow, black });
      } catch (statsErr) {
        logger.error('Restore stats error', { error: statsErr.message, saleId });
        // Không fail restore vì lỗi stats - log và tiếp tục
      }
    }

    logger.info('[Sales] Restored from archive', { saleId });
    socketServer.emitOrderCreated(sale);
    res.json({ success: true, message: 'Đã khôi phục hóa đơn', archived: false });
  } catch (err) {
    logger.error('Restore sale error', { error: err.message });
    res.status(500).json({ error: 'Khôi phục hóa đơn thất bại' });
  }
});

}

function register_post_id_restore_inventory(router) {
// POST /api/sales/:id/restore-inventory - Hoàn kho cho đơn hàng đã xóa (archived)
router.post('/:id/restore-inventory', (req, res) => {
  const saleId = req.params.id;

  try {
    const sale = db.prepare('SELECT * FROM sales WHERE id = ?').get(saleId);
    if (!sale) {
      return res.status(404).json({ error: 'Không tìm thấy hóa đơn' });
    }

    // Kiểm tra xem đơn đã hoàn kho chưa (archived = 1)
    if (sale.archived !== 1) {
      return res.status(400).json({ error: 'Chỉ áp dụng cho đơn hàng đã xóa (archived)' });
    }

    const items = db.prepare('SELECT * FROM sale_items WHERE sale_id = ?').all(saleId);
    if (items.length === 0) {
      return res.status(400).json({ error: 'Không có sản phẩm trong đơn hàng này' });
    }

    // Hoàn kho sản phẩm
    const restoreTx = db.transaction(() => {
      const stmtStockIn = db.prepare('UPDATE products SET stock = stock + ? WHERE id = ?');
      const stmtCustomerName = db.prepare('SELECT name FROM customers WHERE id = ?');
      for (const item of items) {
        stmtStockIn.run(item.quantity, item.product_id);

        // Ghi audit log
        const customer = sale.customer_id
          ? stmtCustomerName.get(sale.customer_id)
          : null;
        AuditService.logStock({
          productId: item.product_id,
          type: 'restore',
          quantity: item.quantity,
          reason: 'manual_restore',
          refId: saleId,
          refType: 'sale',
          customerName: customer ? customer.name : null,
          note: 'Hoàn kho thủ công cho đơn đã xóa',
          req,
        });
      }
    });

    restoreTx();

    logger.info('[Sales] Restored inventory for archived sale', { saleId, itemsCount: items.length });
    res.json({
      success: true,
      message: `Đã hoàn kho ${items.length} sản phẩm cho đơn hàng #${saleId}`,
      restoredItems: items.length
    });
  } catch (err) {
    logger.error('Restore inventory error', { error: err.message });
    res.status(500).json({ error: 'Hoàn kho thất bại: ' + err.message });
  }
});

}

module.exports = {
  register_post_replacement,
  register_post_id_return,
  register_post_id_return_items,
  register_delete_id,
  register_post_id_restore,
  register_post_id_restore_inventory
};
