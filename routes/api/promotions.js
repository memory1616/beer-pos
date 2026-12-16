/**
 * BeerPOS - Promotions API
 *
 * API endpoints cho hệ thống khuyến mãi:
 * - GET /api/promotions - Lấy danh sách khuyến mãi
 * - GET /api/promotions/active - Lấy khuyến mãi đang active
 * - POST /api/promotions - Tạo khuyến mãi mới
 * - PUT /api/promotions/:id - Cập nhật khuyến mãi
 * - DELETE /api/promotions/:id - Xóa khuyến mãi
 * - POST /api/promotions/calculate - Tính giảm giá cho đơn hàng
 *
 * PROMOTION SYSTEM v3 (New Shop + Monthly Reward + Admin Settings):
 * - GET /api/promotions/settings - Lấy cấu hình hệ thống khuyến mãi
 * - PUT /api/promotions/settings - Lưu cấu hình hệ thống khuyến mãi
 * - GET /api/promotions/new-shop/check/:customerId - Kiểm tra quán mới
 * - GET /api/promotions/new-shop/calculate - Tính lít tặng quán mới
 * - GET /api/promotions/reward/status/:customerId - Trạng thái thưởng tháng
 * - GET /api/promotions/reward/highest/:customerId - Thưởng cao nhất khả dụng
 * - GET /api/promotions/reward/remaining/:customerId - Thưởng còn lại
 * - POST /api/promotions/reward/claim - Nhận thưởng tháng
 * - POST /api/promotions/reward/claim-highest - Nhận thưởng cao nhất
 * - GET /api/promotions/reward/history/:customerId - Lịch sử thưởng
 * - GET /api/promotions/dashboard/stats - Stats dashboard khuyến mãi
 * - GET /api/promotions/near-tier - Khách gần đạt mốc
 * - GET /api/promotions/customer/:customerId/overview - Tổng quan khuyến mãi của 1 khách
 */

const express = require('express');
const PromoProgramStore = require('../../src/services/PromoProgramStore');
const { quoteImmediateGifts, applyExtraGifts } = require('../../src/services/immediateGift');
const { quoteDeferredProductGifts, applyDeferredGifts, loadEarningMeasures, claimedProgramIds, previousEarningMonth } = require('../../src/services/deferredProductGift');
const RewardEngine = require('../../src/services/RewardEngine');
const { PAID_QUANTITY_SQL } = require('../../src/services/rewardDeduction');
const router = express.Router();
const db = require('../../database');
const logger = require('../../src/utils/logger');
const { PromotionService } = require('../../src/services');
const { cache, cacheKeys } = require('../../src/cache');
const socketServer = require('../../src/socket/socketServer');

/**
 * GET /api/promotions
 * Lấy tất cả khuyến mãi
 */
router.get('/', (req, res) => {
  try {
    const { active } = req.query;

    let sql = 'SELECT * FROM promotions';
    const params = [];

    if (active === '1') {
      const today = db.getVietnamDateStr();
      sql += ' WHERE active = 1 AND (start_date IS NULL OR start_date <= ?) AND (end_date IS NULL OR end_date >= ?)';
      params.push(today, today);
    }

    sql += ' ORDER BY priority DESC, created_at DESC';

    const promotions = db.prepare(sql).all(...params);

    res.json({
      success: true,
      data: promotions
    });
  } catch (e) {
    logger.error('Promotions API error:', e);
    res.status(500).json({ success: false, error: e.message });
  }
});

/**
 * GET /api/promotions/active
 * Lấy khuyến mãi đang active (dùng cho POS)
 */
router.get('/active', (req, res) => {
  try {
    const promotions = PromotionService.getActivePromotions();

    res.json({
      success: true,
      data: promotions
    });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

/**
 * GET /api/promotions/products
 * Lấy danh sách sản phẩm bia để xuất thưởng (chỉ keg, có tồn kho)
 */
router.get('/products', (req, res) => {
  try {
    const products = db.prepare(`
      SELECT id, name, slug, type, stock
      FROM products
      WHERE archived = 0 AND type = 'keg' AND stock > 0
      ORDER BY name
    `).all();
    res.json({ success: true, data: products });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});


/**
 * GET /api/promotions/settings
 * Lấy cấu hình hệ thống khuyến mãi
 */
router.get('/settings', (req, res) => {
  try {
    const settings = PromotionService.getSystemPromotionSettings();
    res.json({ success: true, data: settings });
  } catch (e) {
    logger.error('get settings error:', e);
    res.status(500).json({ success: false, error: e.message });
  }
});

/**
 * PUT /api/promotions/settings
 * Lưu cấu hình hệ thống khuyến mãi
 * Body: { newShopEnabled, newShopGoldBuy, newShopGoldFree, rewardEnabled, startDate, endDate }
 * LUUU Y: newShopDays da bang chi ngay duoc xac dinh theo created_day (ko con la tham so)
 * QUY TẮC 2026-11-22: quán mới CHỈ tặng bia vàng, tỉ lệ áp dụng cho TỔNG vàng+đen
 *   → newShopBlackBuy/Free KHÔNG còn dùng (giữ trong DB để tương thích).
 * BIA INOX V2: rewardTiers là CỐ ĐỊNH 300L→20L, 500L→40L - bỏ qua từ payload.
 */
router.put('/settings', (req, res) => {
  try {
    const {
      newShopEnabled,
      newShopGoldBuy,
      newShopGoldFree,
      rewardEnabled,
      startDate,
      endDate
    } = req.body;

    const current = PromotionService.getSystemPromotionSettings();
    const rewardTiers = Array.isArray(req.body.rewardTiers) ? req.body.rewardTiers : current.rewardTiers;

    const settings = PromotionService.saveSystemPromotionSettings({
      newShopEnabled: newShopEnabled !== undefined ? !!newShopEnabled : undefined,
      newShopGoldBuy: newShopGoldBuy !== undefined ? parseInt(newShopGoldBuy) || 10 : undefined,
      newShopGoldFree: newShopGoldFree !== undefined ? parseInt(newShopGoldFree) || 1 : undefined,
      rewardEnabled: rewardEnabled !== undefined ? !!rewardEnabled : undefined,
      rewardTiers,
      startDate: startDate !== undefined ? (startDate || null) : current.startDate,
      endDate: endDate !== undefined ? (endDate || null) : current.endDate
    });
    syncProgramsFromSettings(req.body);

    // Emit realtime update to all clients
    try {
      socketServer.forceRefetch(['promotion_settings', 'promotion']);
    } catch (_) {}

    logger.info('[PROMOTION] Settings updated', {
      newShopEnabled, newShopGoldBuy, newShopGoldFree,
      rewardEnabled,
      startDate, endDate
    });

    res.json({ success: true, data: settings, message: 'Đã lưu cài đặt khuyến mãi!' });
  } catch (e) {
    logger.error('save settings error:', e);
    res.status(500).json({ success: false, error: e.message });
  }
});

function syncProgramsFromSettings(body) {
  const programs = PromoProgramStore.listPrograms(db);
  const shop = programs.find((p) => p.code === 'new_shop');
  if (shop && shop.tiers[0]) {
    const tier = shop.tiers[0];
    if (body.newShopGoldBuy != null && tier.buys[0]) tier.buys[0].quantity = parseInt(body.newShopGoldBuy, 10);
    if (body.newShopGoldFree != null && tier.gifts[0]) tier.gifts[0].quantity = parseInt(body.newShopGoldFree, 10);
    PromoProgramStore.updateProgram(db, shop.id, shop);
  }
  const monthly = programs.find((p) => p.code === 'monthly_volume');
  if (monthly && Array.isArray(body.rewardTiers) && body.rewardTiers.length >= 2) {
    monthly.colorThresholds = body.rewardTiers.map((tier, index) => ({
      threshold: tier.threshold,
      reward: tier.reward,
      sort_order: index + 1,
    }));
    monthly.tiers = [];
    PromoProgramStore.updateProgram(db, monthly.id, monthly);
  }
}

router.get('/programs', (req, res) => {
  try {
    res.json({ success: true, data: PromoProgramStore.listPrograms(db) });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

router.post('/programs', (req, res) => {
  try {
    const id = PromoProgramStore.createProgram(db, req.body || {});
    res.status(201).json({ success: true, data: PromoProgramStore.listPrograms(db).find((p) => p.id === id) });
  } catch (e) {
    res.status(400).json({ success: false, error: e.message });
  }
});

router.put('/programs/:id', (req, res) => {
  try {
    const data = PromoProgramStore.updateProgram(db, Number(req.params.id), req.body || {});
    res.json({ success: true, data });
  } catch (e) {
    const status = /không thấy chương trình/.test(e.message) ? 404 : 400;
    res.status(status).json({ success: false, error: e.message });
  }
});

router.delete('/programs/:id', (req, res) => {
  try {
    const existing = PromoProgramStore.listPrograms(db).find((p) => p.id === Number(req.params.id));
    PromoProgramStore.deleteProgram(db, Number(req.params.id));
    if (existing && existing.code === 'monthly_volume') {
      db.prepare("DELETE FROM pending_rewards WHERE mode IS NULL OR mode != 'NEW_SHOP'").run();
    } else if (existing && existing.code === 'new_shop') {
      db.prepare("DELETE FROM pending_rewards WHERE mode = 'NEW_SHOP'").run();
    }
    res.json({ success: true });
  } catch (e) {
    res.status(400).json({ success: false, error: e.message });
  }
});

router.post('/quote', (req, res) => {
  try {
    const customerId = req.body && req.body.customerId;
    const customer = customerId
      ? db.prepare('SELECT promotion_enabled, new_shop_enabled, reward_enabled FROM customers WHERE id = ?').get(customerId)
      : { promotion_enabled: 1, new_shop_enabled: 1, reward_enabled: 1 };
    const items = (req.body && req.body.items) || [];
    const deferred = customerId
      ? RewardEngine.resolveEntitlements(customerId, { write: false })
      : { yellowReward: 0, blackReward: 0, totalReward: 0 };
    const planned = RewardEngine.applyToOrderItems(items, deferred);
    const orderDate = (req.body && req.body.orderDate) || db.getBusinessDateStr();
    const immediateGifts = quoteImmediateGifts(db, { customer, orderDate, items: planned.items });
    let merged = applyExtraGifts(planned.items, immediateGifts);
    let deferredProductGifts = [];
    if (customerId) {
      const earning = previousEarningMonth();
      const start = new Date(earning.year, earning.month - 1, 1);
      const end = new Date(earning.year, earning.month, 0, 23, 59, 59, 999);
      if (PromotionService._isMonthInPromotionPeriod(start, end)) {
        deferredProductGifts = quoteDeferredProductGifts(db, {
          customer,
          earningYear: earning.year,
          earningMonth: earning.month,
          measures: loadEarningMeasures(db, customerId, earning.year, earning.month),
          claimedProgramIds: claimedProgramIds(db, customerId, earning.month, earning.year),
          isCreationMonth: PromotionService.determinePromotionProgram(customerId, earning.year, earning.month) === 'NEW_CUSTOMER',
        });
        merged = applyDeferredGifts(merged, deferredProductGifts);
      }
    }
    res.json({ success: true, items: merged, immediateGifts, deferred, deferredProductGifts });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

/**
 * GET /api/promotions/near-tier
 * Danh sách khách gần đạt mốc thưởng
 * (đặt TRƯỚC /:id để không bị shadow bởi route tham số)
 */
router.get('/near-tier', (req, res) => {
  try {
    const limit = parseInt(req.query.limit) || 10;
    const customers = PromotionService.getNearRewardCustomers(limit);
    res.json({ success: true, data: customers });
  } catch (e) {
    logger.error('near-tier error:', e);
    res.status(500).json({ success: false, error: e.message });
  }
});

/**
 * GET /api/promotions/:id
 * Lấy chi tiết 1 khuyến mãi
 */
router.get('/:id', (req, res) => {
  try {
    const { id } = req.params;

    const promo = db.prepare('SELECT * FROM promotions WHERE id = ?').get(id);

    if (!promo) {
      return res.status(404).json({ success: false, error: 'Không tìm thấy khuyến mãi' });
    }

    res.json({
      success: true,
      data: promo
    });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

/**
 * POST /api/promotions
 * Tạo khuyến mãi mới
 */
router.post('/', (req, res) => {
  try {
    const result = PromotionService.create(req.body);

    if (!result.success) {
      return res.status(400).json(result);
    }

    // Invalidate cache
    cache.delete(cacheKeys.PROMOTIONS);

    res.json({
      success: true,
      data: { promotionId: result.promotionId }
    });
  } catch (e) {
    logger.error('Create promotion error:', e);
    res.status(500).json({ success: false, error: e.message });
  }
});

/**
 * PUT /api/promotions/:id
 * Cập nhật khuyến mãi
 */
router.put('/:id', (req, res) => {
  try {
    const { id } = req.params;
    const {
      name, description, type, value, min_order_value, max_discount,
      customer_tier, customer_segments, product_id, buy_quantity, get_quantity,
      active, start_date, end_date, priority
    } = req.body;

    const existing = db.prepare('SELECT * FROM promotions WHERE id = ?').get(id);
    if (!existing) {
      return res.status(404).json({ success: false, error: 'Không tìm thấy khuyến mãi' });
    }

    db.prepare(`
      UPDATE promotions SET
        name = ?,
        description = ?,
        type = ?,
        value = ?,
        min_order_value = ?,
        max_discount = ?,
        customer_tier = ?,
        customer_segments = ?,
        product_id = ?,
        buy_quantity = ?,
        get_quantity = ?,
        active = ?,
        start_date = ?,
        end_date = ?,
        priority = ?,
        updated_at = CURRENT_TIMESTAMP
      WHERE id = ?
    `).run(
      name, description, type, value || 0, min_order_value || null,
      max_discount || null, customer_tier || null,
      customer_segments ? JSON.stringify(customer_segments) : null,
      product_id || null, buy_quantity || null, get_quantity || null,
      active !== undefined ? (active ? 1 : 0) : 1,
      start_date || null, end_date || null, priority || 0,
      id
    );

    // Invalidate cache
    cache.delete(cacheKeys.PROMOTIONS);

    res.json({
      success: true,
      message: 'Đã cập nhật khuyến mãi'
    });
  } catch (e) {
    logger.error('Update promotion error:', e);
    res.status(500).json({ success: false, error: e.message });
  }
});

/**
 * DELETE /api/promotions/:id
 * Xóa khuyến mãi
 */
router.delete('/:id', (req, res) => {
  try {
    const { id } = req.params;

    const existing = db.prepare('SELECT * FROM promotions WHERE id = ?').get(id);
    if (!existing) {
      return res.status(404).json({ success: false, error: 'Không tìm thấy khuyến mãi' });
    }

    db.prepare('DELETE FROM promotions WHERE id = ?').run(id);

    // Invalidate cache
    cache.delete(cacheKeys.PROMOTIONS);

    res.json({
      success: true,
      message: 'Đã xóa khuyến mãi'
    });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

/**
 * POST /api/promotions/calculate
 * Tính giảm giá cho đơn hàng
 *
 * Body: {
 *   customerId: number,
 *   items: [{ productId, quantity }],
 *   subtotal: number
 * }
 */
router.post('/calculate', (req, res) => {
  try {
    const { customerId, items, subtotal } = req.body;

    if (!subtotal) {
      return res.status(400).json({ success: false, error: 'Thiếu subtotal' });
    }

    const cart = {
      customerId: customerId ? parseInt(customerId) : null,
      items: items || [],
      subtotal: parseFloat(subtotal)
    };

    const result = PromotionService.calculateDiscount(cart);

    res.json({
      success: true,
      data: result
    });
  } catch (e) {
    logger.error('Calculate discount error:', e);
    res.status(500).json({ success: false, error: e.message });
  }
});

/**
 * GET /api/segments
 * Lấy danh sách phân khúc khách hàng
 */
router.get('/segments/list', (req, res) => {
  try {
    const segments = db.prepare(`
      SELECT * FROM customer_segments WHERE active = 1 ORDER BY name
    `).all();

    res.json({
      success: true,
      data: segments
    });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

/**
 * POST /api/segments
 * Tạo phân khúc mới
 */
router.post('/segments', (req, res) => {
  try {
    const { name, code, color, icon, rules, discount_percent } = req.body;

    const result = db.prepare(`
      INSERT INTO customer_segments (name, code, color, icon, rules, discount_percent)
      VALUES (?, ?, ?, ?, ?, ?)
    `).run(
      name, code, color || '#3B82F6', icon || '👥',
      rules ? JSON.stringify(rules) : null,
      discount_percent || 0
    );

    res.json({
      success: true,
      data: { segmentId: result.lastInsertRowid }
    });
  } catch (e) {
    res.status(500).json({ success: false, error: e.message });
  }
});

// ============================================================
// PROMOTION SYSTEM v2: NEW SHOP + MONTHLY REWARD
// ============================================================

/**
 * GET /api/promotions/new-shop/check/:customerId
 * Kiểm tra khách hàng có phải "quán mới" không
 */
router.get('/new-shop/check/:customerId', (req, res) => {
  try {
    const customerId = parseInt(req.params.customerId);
    if (!customerId) return res.status(400).json({ success: false, error: 'ID không hợp lệ' });

    const result = PromotionService.isNewShopEligible(customerId);
    res.json({ success: true, data: result });
  } catch (e) {
    logger.error('new-shop check error:', e);
    res.status(500).json({ success: false, error: e.message });
  }
});

/**
 * GET /api/promotions/new-shop/calculate?gold=25&black=45
 * Tính lít được tặng cho quán mới
 */
router.get('/new-shop/calculate', (req, res) => {
  try {
    const gold = parseInt(req.query.gold) || 0;
    const black = parseInt(req.query.black) || 0;

    const result = PromotionService.calculateNewShopPromotion(gold, black);
    res.json({ success: true, data: result });
  } catch (e) {
    logger.error('new-shop calculate error:', e);
    res.status(500).json({ success: false, error: e.message });
  }
});

/**
 * GET /api/promotions/new-shop/monthly-summary/:customerId
 *
 * Trả về tổng sản lượng + số lít đã tặng trong THÁNG MỞ QUÁN của khách.
 *
 * QUY TẮC 2026-11-22:
 *   "Quán mới" = tháng có created_at (không phụ thuộc ngày nào).
 *   Tổng sản lượng tháng áp dụng tỉ lệ "mua X tặng Y" theo cài đặt.
 *   KHÔNG cộng dồn qua tháng.
 *
 * Frontend dùng endpoint này để preview chính xác (không chỉ tính đơn hiện tại).
 */
router.get('/new-shop/monthly-summary/:customerId', (req, res) => {
  try {
    const customerId = parseInt(req.params.customerId);
    if (!customerId) return res.status(400).json({ success: false, error: 'ID không hợp lệ' });

    const customer = db.prepare('SELECT created_at, promotion_enabled, new_shop_enabled FROM customers WHERE id = ?').get(customerId);
    if (!customer || !customer.created_at) {
      return res.json({
        success: true,
        data: {
          eligible: false,
          reason: 'Không tìm thấy khách hàng',
          yellowVolume: 0,
          blackVolume: 0,
          yellowReward: 0,
          blackReward: 0,
          totalReward: 0
        }
      });
    }

    // ── Cờ bật/tắt ở mức KHÁCH HÀNG ────────────────────────────────────
    // Khách bị admin tắt riêng "khuyến mãi quán mới" (new_shop_enabled)
    // hoặc tắt chung "tham gia CTKM" (promotion_enabled) → không hiển thị card.
    if (customer.promotion_enabled === 0) {
      return res.json({
        success: true,
        data: {
          eligible: false,
          reason: 'Khách đã tắt tham gia CTKM',
          yellowVolume: 0,
          blackVolume: 0,
          yellowReward: 0,
          blackReward: 0,
          totalReward: 0
        }
      });
    }

    if (customer.new_shop_enabled === 0) {
      return res.json({
        success: true,
        data: {
          eligible: false,
          reason: 'Khách đã tắt khuyến mãi quán mới',
          yellowVolume: 0,
          blackVolume: 0,
          yellowReward: 0,
          blackReward: 0,
          totalReward: 0
        }
      });
    }

    const created = new Date(customer.created_at);
    const openYear = created.getFullYear();
    const openMonth = created.getMonth() + 1;
    const now = new Date();
    const isOpenMonth = now.getFullYear() === openYear && now.getMonth() + 1 === openMonth;

    if (!isOpenMonth) {
      return res.json({
        success: true,
        data: {
          eligible: false,
          openYear,
          openMonth,
          reason: 'Không thuộc tháng mở quán',
          yellowVolume: 0,
          blackVolume: 0,
          yellowReward: 0,
          blackReward: 0,
          totalReward: 0
        }
      });
    }

    const calc = PromotionService.calculateNewShopMonthlyReward(customerId, openYear, openMonth);
    res.json({
      success: true,
      data: {
        eligible: true,
        openYear,
        openMonth,
        yellowVolume: calc.yellowVolume,
        blackVolume: calc.blackVolume,
        yellowReward: calc.yellowReward,
        blackReward: calc.blackReward,
        totalReward: calc.totalReward
      }
    });
  } catch (e) {
    logger.error('new-shop monthly-summary error:', e);
    res.status(500).json({ success: false, error: e.message });
  }
});

/**
 * GET /api/promotions/reward/status/:customerId
 * Lấy trạng thái thưởng tháng của khách
 */
router.get('/reward/status/:customerId', (req, res) => {
  try {
    const customerId = parseInt(req.params.customerId);
    if (!customerId) return res.status(400).json({ success: false, error: 'ID không hợp lệ' });

    const status = PromotionService.getRewardStatus(customerId);
    if (!status) return res.status(404).json({ success: false, error: 'Không tìm thấy khách hàng' });

    res.json({ success: true, data: status });
  } catch (e) {
    logger.error('reward status error:', e);
    res.status(500).json({ success: false, error: e.message });
  }
});

/**
 * POST /api/promotions/reward/claim
 * Nhận thưởng tháng
 * Body: { customerId, productId }
 */
router.post('/reward/claim', (req, res) => {
  try {
    const { customerId, productId } = req.body;

    if (!customerId) return res.status(400).json({ success: false, error: 'Thiếu customerId' });
    if (!productId) return res.status(400).json({ success: false, error: 'Thiếu productId (sản phẩm để xuất thưởng)' });

    const result = PromotionService.claimMonthlyReward(parseInt(customerId), parseInt(productId));

    if (!result.success) {
      return res.status(400).json({ success: false, error: result.error });
    }

    // Emit events để refresh realtime
    try {
      socketServer.emitInventoryUpdated();
      socketServer.emitReportUpdated({ reason: 'reward_claimed', customerId: parseInt(customerId) });
    } catch (_) {}

    res.json({
      success: true,
      data: {
        saleId: result.saleId,
        rewardLiters: result.rewardLiters,
        tier: result.tier,
        message: `Đã xuất thưởng ${result.rewardLiters}L cho khách hàng!`
      }
    });
  } catch (e) {
    logger.error('claim reward error:', e);
    res.status(500).json({ success: false, error: e.message });
  }
});

/**
 * GET /api/promotions/reward/history/:customerId
 * Lấy lịch sử nhận thưởng
 */
router.get('/reward/history/:customerId', (req, res) => {
  try {
    const customerId = parseInt(req.params.customerId);
    if (!customerId) return res.status(400).json({ success: false, error: 'ID không hợp lệ' });

    const history = PromotionService.getRewardHistory(customerId);
    res.json({ success: true, data: history });
  } catch (e) {
    logger.error('reward history error:', e);
    res.status(500).json({ success: false, error: e.message });
  }
});

/**
 * GET /api/promotions/dashboard/stats
 * Stats dashboard khuyến mãi
 */
router.get('/dashboard/stats', (req, res) => {
  try {
    const now = new Date();
    const year = now.getFullYear();
    const month = now.getMonth() + 1;

    const activeNewShops = PromotionService.getActiveNewShopCount();
    const nearTier = PromotionService.getNearRewardCustomers(10);
    const rewardSummary = PromotionService.getMonthlyRewardSummary(year, month);

    // Tổng lít khuyến mãi quán mới trong tháng
    const newShopPromoSummary = db.prepare(`
      SELECT COALESCE(SUM(promo_free_liters), 0) as total_free_liters
      FROM sales
      WHERE promo_type = 'NEW_SHOP'
        AND strftime('%Y', date) = ?
        AND strftime('%m', date) = ?
    `).get(String(year), String(month).padStart(2, '0'));

    res.json({
      success: true,
      data: {
        activeNewShops,
        monthlyRewardClaims: rewardSummary.total_claims,
        monthlyRewardLiters: rewardSummary.total_liters,
        monthlyNewShopFreeLiters: newShopPromoSummary ? newShopPromoSummary.total_free_liters : 0,
        nearTierCustomers: nearTier
      }
    });
  } catch (e) {
    logger.error('promotion dashboard stats error:', e);
    res.status(500).json({ success: false, error: e.message });
  }
});

// ================================================================
// PROMOTION SYSTEM v3: ADMIN SETTINGS
// ================================================================





/**
 * GET /api/promotions/reward/highest/:customerId
 * Lấy thưởng cao nhất khách có thể nhận (tier hiện tại - đã nhận)
 */
router.get('/reward/highest/:customerId', (req, res) => {
  try {
    const customerId = parseInt(req.params.customerId);
    if (!customerId) return res.status(400).json({ success: false, error: 'ID không hợp lệ' });

    const result = PromotionService.getHighestEligibleReward(customerId);
    res.json({ success: true, data: result });
  } catch (e) {
    logger.error('reward highest error:', e);
    res.status(500).json({ success: false, error: e.message });
  }
});

/**
 * GET /api/promotions/reward/remaining/:customerId
 * Lấy số lít thưởng còn lại khách có thể nhận
 */
router.get('/reward/remaining/:customerId', (req, res) => {
  try {
    const customerId = parseInt(req.params.customerId);
    if (!customerId) return res.status(400).json({ success: false, error: 'ID không hợp lệ' });

    const remaining = PromotionService.getRemainingReward(customerId);
    res.json({ success: true, data: { remaining } });
  } catch (e) {
    logger.error('reward remaining error:', e);
    res.status(500).json({ success: false, error: e.message });
  }
});

/**
 * POST /api/promotions/reward/claim-highest
 * Nhận thưởng cao nhất (tự động tính remaining reward)
 * Body: { customerId, productId }
 */
router.post('/reward/claim-highest', (req, res) => {
  try {
    const { customerId, productId } = req.body;
    if (!customerId) return res.status(400).json({ success: false, error: 'Thiếu customerId' });
    if (!productId) return res.status(400).json({ success: false, error: 'Thiếu productId' });

    const result = PromotionService.claimHighestReward(parseInt(customerId), parseInt(productId));

    if (!result.success) {
      return res.status(400).json({ success: false, error: result.error });
    }

    // Emit events
    try {
      socketServer.emitInventoryUpdated();
      socketServer.emitReportUpdated({ reason: 'reward_claimed', customerId: parseInt(customerId) });
      socketServer.emitCustomerUpdated({ id: parseInt(customerId) });
    } catch (_) {}

    res.json({
      success: true,
      data: {
        saleId: result.saleId,
        rewardLiters: result.rewardLiters,
        tier: result.tier,
        message: `Đã xuất thưởng ${result.rewardLiters}L!`
      }
    });
  } catch (e) {
    logger.error('claim highest reward error:', e);
    res.status(500).json({ success: false, error: e.message });
  }
});

/**
 * GET /api/promotions/customer/:customerId/overview
 * Tổng quan khuyến mãi của 1 khách (quán mới + thưởng tháng)
 * Dùng cho POS khi chọn khách
 */
/**
 * GET /api/promotions/sale/:saleId/volume-snapshot
 * Point-in-time: so lieu KM san luong TAI THOI DIEM don hang duoc tao.
 * Dung cho MODAL HOA DON (mo lai don cu -> hien thi dung so lieu luc do).
 */
router.get('/sale/:saleId/volume-snapshot', (req, res) => {
  try {
    const saleId = parseInt(req.params.saleId);
    if (!saleId) return res.status(400).json({ success: false, error: 'ID khong hop le' });

    const snapshot = PromotionService.getVolumePromoSnapshotForSale(saleId);
    if (!snapshot) {
      return res.status(404).json({ success: false, error: 'Khong tim thay don hoac don khong co khach hang' });
    }

    res.json({ success: true, data: snapshot });
  } catch (e) {
    logger.error('volume-snapshot error:', e);
    res.status(500).json({ success: false, error: e.message });
  }
});

router.get('/customer/:customerId/overview', (req, res) => {
  try {
    const customerId = parseInt(req.params.customerId);
    if (!customerId) return res.status(400).json({ success: false, error: 'ID không hợp lệ' });

    const customer = db.prepare('SELECT id, name, promotion_enabled, new_shop_enabled, reward_enabled, created_at FROM customers WHERE id = ?').get(customerId);
    if (!customer) return res.status(404).json({ success: false, error: 'Không tìm thấy khách hàng' });

    const settings = PromotionService.getSystemPromotionSettings();

    // Customer-level overrides (null = use system default)
    const customerNewShopEnabled = customer.new_shop_enabled !== null ? customer.new_shop_enabled : 1;
    const customerRewardEnabled = customer.reward_enabled !== null ? customer.reward_enabled : 1;

    // Dùng helper mới: xác định loại KM dựa trên ngày tạo khách
    const promoType = PromotionService.getCustomerPromotionType(customerId);
    const { isNewShopPromotion, isRewardEligible, reason } = promoType;

    // Chỉ hiển thị thông tin quán mới nếu được phép
    let newShopInfo = null;
    if (isNewShopPromotion && customer.promotion_enabled !== 0 && customerNewShopEnabled) {
      newShopInfo = PromotionService.isNewShopEligible(customerId);
    }

    // Tính thưởng doanh số nếu được phép
    let rewardInfo = null;
    if (isRewardEligible && customer.promotion_enabled !== 0 && customerRewardEnabled) {
      rewardInfo = PromotionService.calculateMonthlyReward(customerId);
    }

    // Tính promotionStartDate dựa trên ngày tạo khách
    const promoStartDate = PromotionService.getPromotionStartDate(customer);

    res.json({
      success: true,
      data: {
        customerId,
        customerName: customer.name,
        createdAt: customer.created_at,
        promotionEnabled: customer.promotion_enabled !== 0,
        newShopEnabled: customerNewShopEnabled,
        rewardEnabled: customerRewardEnabled,
        systemNewShopEnabled: settings.newShopEnabled,
        systemRewardEnabled: settings.rewardEnabled,
        // Loại KM mới dựa trên ngày tạo
        isNewShopPromotion,
        isRewardEligible,
        promotionReason: reason,
        promotionStartDate: promoStartDate,
        // Backward compat
        isInNewShopPeriod: isNewShopPromotion,
        canReceiveReward: isRewardEligible,
        isWithinPromotionPeriod: PromotionService.isWithinPromotionPeriod(),
        promotionEndDate: settings.endDate,
        newShop: newShopInfo,
        newShopSettings: {
          // QUY TẮC 2026-11-22: quán mới chỉ tặng bia vàng, tỉ lệ áp dụng cho TỔNG vàng+đen.
          goldBuy: settings.newShopGoldBuy,
          goldFree: settings.newShopGoldFree,
          // Tương thích client cũ — không dùng tính thưởng.
          blackBuy: settings.newShopGoldBuy,
          blackFree: 0
        },
        rewardTiers: settings.rewardTiers,
        monthlyReward: rewardInfo
      }
    });
  } catch (e) {
    logger.error('customer overview error:', e);
    res.status(500).json({ success: false, error: e.message });
  }
});

/**
 * PUT /api/promotions/customer/:id
 * Bật/tắt khuyến mãi cho khách (từng loại hoặc tất cả)
 * Body: { enabled?: boolean, newShopEnabled?: boolean, rewardEnabled?: boolean }
 */
router.put('/customer/:id', (req, res) => {
  try {
    const customerId = parseInt(req.params.id);
    if (!customerId) return res.status(400).json({ success: false, error: 'ID không hợp lệ' });

    const { enabled, newShopEnabled, rewardEnabled } = req.body;

    const customer = db.prepare('SELECT id FROM customers WHERE id = ?').get(customerId);
    if (!customer) return res.status(404).json({ success: false, error: 'Không tìm thấy khách hàng' });

    // Build update query dynamically
    const updates = [];
    const values = [];

    if (enabled !== undefined) {
      updates.push('promotion_enabled = ?');
      values.push(enabled ? 1 : 0);
    }
    if (newShopEnabled !== undefined) {
      updates.push('new_shop_enabled = ?');
      values.push(newShopEnabled ? 1 : 0);
    }
    if (rewardEnabled !== undefined) {
      updates.push('reward_enabled = ?');
      values.push(rewardEnabled ? 1 : 0);
    }

    if (updates.length === 0) {
      return res.status(400).json({ success: false, error: 'Không có gì để cập nhật' });
    }

    updates.push('updated_at = CURRENT_TIMESTAMP');
    values.push(customerId);

    const sql = `UPDATE customers SET ${updates.join(', ')} WHERE id = ?`;
    const stmt = db.prepare(sql);
    stmt.run(...values);

    // Emit realtime update
    try {
      socketServer.emitCustomerUpdated({ id: customerId });
    } catch (e) {
      logger.error('Socket emit error:', e.message, e.stack);
    }

    res.json({
      success: true,
      message: 'Đã cập nhật khuyến mãi'
    });
  } catch (e) {
    logger.error('PUT /api/promotions/customer/:id error:', e.message, e.stack);
    res.status(500).json({ success: false, error: e.message });
  }
});

/**
 * PUT /api/customers/:id/promotion
 * Bật/tắt khuyến mãi cho khách (legacy - tất cả khuyến mãi)
 * Body: { enabled: boolean }
 */
router.put('/customer/:id/promotion', (req, res) => {
  try {
    const customerId = parseInt(req.params.id);
    if (!customerId) return res.status(400).json({ success: false, error: 'ID không hợp lệ' });

    const { enabled } = req.body;
    const promotionEnabled = enabled ? 1 : 0;

    const customer = db.prepare('SELECT id FROM customers WHERE id = ?').get(customerId);
    if (!customer) return res.status(404).json({ success: false, error: 'Không tìm thấy khách hàng' });

    db.prepare('UPDATE customers SET promotion_enabled = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?').run(promotionEnabled, customerId);

    // Emit realtime update
    try {
      socketServer.emitCustomerUpdated({ id: customerId, promotion_enabled: promotionEnabled });
    } catch (_) {}

    logger.info(`[PROMOTION] Customer ${customerId} promotion_enabled set to ${promotionEnabled}`);

    res.json({
      success: true,
      message: enabled ? 'Đã bật khuyến mãi cho khách' : 'Đã tắt khuyến mãi cho khách'
    });
  } catch (e) {
    try { logger.error('update customer promotion error:', e); } catch (_) {}
    res.status(500).json({ success: false, error: e.message });
  }
});

/**
 * POST /api/promotions/reward/auto-generate
 * Quét và tạo pending_rewards cho tất cả khách đủ điều kiện trong tháng
 * Body: { month, year } hoặc mặc định tháng trước
 *
 * Cron-friendly: gọi vào đầu mỗi tháng để tránh bug "khách đủ SL nhưng không nhận thưởng"
 * vì pending_rewards chỉ được tạo khi có ai đó mở /sale và gọi getRewardForPrevMonth.
 */
router.post('/reward/auto-generate', (req, res) => {
  try {
    const now = new Date();
    const month = parseInt(req.body.month ?? req.query.month ?? (now.getMonth() + 1), 10);
    const year = parseInt(req.body.year ?? req.query.year ?? now.getFullYear(), 10);

    const settings = PromotionService.getSystemPromotionSettings();
    if (!settings.rewardEnabled) {
      return res.status(400).json({ success: false, error: 'Chương trình thưởng đang tắt' });
    }

    const rewardTiers = settings.rewardTiers || [];
    if (rewardTiers.length === 0) {
      return res.status(400).json({ success: false, error: 'Chưa cấu hình reward tiers' });
    }

    // Lấy default product
    const defaultProduct = db.prepare(`
      SELECT id FROM products WHERE archived = 0 AND type = 'keg'
        AND (name LIKE '%Vàng%' OR name LIKE '%VANG%' OR name LIKE '%vàng%' OR name LIKE '%Gold%')
        AND (name NOT LIKE '%Đen%' AND name NOT LIKE '%DEN%' AND name NOT LIKE '%den%')
      ORDER BY id ASC LIMIT 1
    `).get() || db.prepare(`SELECT id FROM products WHERE archived = 0 AND type = 'keg' ORDER BY id ASC LIMIT 1`).get();

    // Lấy tất cả khách đủ điều kiện trong tháng
    // QUAN TRỌNG: MONTHLY_BONUS là đơn thưởng doanh số (có cả phần trả tiền + phần free),
    //              chỉ loại phần si.price=0 (bia tặng), KHÔNG loại cả đơn.
    // Bia Inox V2: lấy product_name để phân loại vàng/đen
    const monthStr = String(month).padStart(2, '0');
    const allSaleItems = db.prepare(`
      SELECT s.customer_id, p.name AS product_name, ${PAID_QUANTITY_SQL} AS quantity
      FROM sales s
      JOIN sale_items si ON si.sale_id = s.id
      JOIN products p ON p.id = si.product_id
      WHERE s.type = 'sale'
        AND s.archived = 0
        AND si.price > 0
        AND p.type = 'keg'
        AND strftime('%Y', s.date) = ? AND strftime('%m', s.date) = ?
    `).all(String(year), monthStr);

    // Group by customer_id: { yellow, black, total }
    const litersByCustomer = {};
    for (const item of allSaleItems) {
      if (!item.customer_id) continue;
      if (!litersByCustomer[item.customer_id]) {
        litersByCustomer[item.customer_id] = { yellow: 0, black: 0, total: 0 };
      }
      const q = Number(item.quantity) || 0;
      litersByCustomer[item.customer_id].total += q;
      if (PromotionService.classifyBeer(item.product_name) === 'black') {
        litersByCustomer[item.customer_id].black += q;
      } else {
        litersByCustomer[item.customer_id].yellow += q;
      }
    }

    const customers = db.prepare(`
      SELECT c.id, c.name, c.created_at, c.reward_enabled, c.promotion_enabled
      FROM customers c
      WHERE c.reward_enabled != 0 AND c.promotion_enabled != 0
    `).all();

    const results = { created: [], skipped_existing: [], skipped_newcustomer: [], skipped_lowvolume: [] };

    const insertStmt = db.prepare(`
      INSERT OR IGNORE INTO pending_rewards
        (customer_id, reward_month, reward_year, reward_liters, reward_yellow_liters, reward_black_liters, mode, reward_tier, product_id, created_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, CURRENT_TIMESTAMP)
    `);
    const checkExisting = db.prepare(`
      SELECT id FROM pending_rewards WHERE customer_id = ? AND reward_month = ? AND reward_year = ?
    `);
    const checkClaimed = db.prepare(`
      SELECT COUNT(*) as cnt FROM reward_history WHERE customer_id = ? AND note LIKE ?
    `);

    const txn = db.transaction(() => {
      for (const cust of customers) {
        // Bỏ qua THÁNG MỞ QUÁN (NEW_CUSTOMER / quán mới)
        // QUY TẮC 2026-11-22: tháng mở quán = tháng có created_at (không phụ thuộc ngày nào)
        const created = new Date(cust.created_at);
        if (created.getFullYear() === year && (created.getMonth() + 1) === month) {
          results.skipped_newcustomer.push({ id: cust.id, name: cust.name, reason: 'thang mo quan' });
          continue;
        }

        // Bỏ qua khách có đơn NEW_SHOP trong tháng
        const hasNewShop = db.prepare(`
          SELECT COUNT(*) as cnt FROM sales
          WHERE customer_id = ? AND promo_type = 'NEW_SHOP' AND archived = 0
            AND strftime('%Y', date) = ? AND strftime('%m', date) = ?
        `).get(cust.id, String(year), monthStr);
        if (hasNewShop && hasNewShop.cnt > 0) {
          results.skipped_newcustomer.push({ id: cust.id, name: cust.name, reason: 'NEW_SHOP' });
          continue;
        }

        // Bỏ qua nếu đã nhận thưởng tháng này
        const claimed = checkClaimed.get(cust.id, `%tháng ${month}/${year}%`);
        if (claimed && claimed.cnt > 0) {
          results.skipped_existing.push({ id: cust.id, name: cust.name, reason: 'already claimed' });
          continue;
        }

        // Bia Inox V2: dùng calculatePromotion()
        const liters = litersByCustomer[cust.id] || { yellow: 0, black: 0, total: 0 };
        const calc = require('../../src/services/promotionCalc').calculatePromotion(liters.yellow, liters.black);

        if (!calc || calc.totalReward <= 0) {
          results.skipped_lowvolume.push({ id: cust.id, name: cust.name, liters: liters.total, yellow: liters.yellow, black: liters.black });
          continue;
        }

        // Bỏ qua nếu đã có pending
        const existing = checkExisting.get(cust.id, month, year);
        if (existing) {
          results.skipped_existing.push({ id: cust.id, name: cust.name, reason: 'already pending' });
          continue;
        }

        const tierName = `BONUS_${calc.totalReward}L`;
        const goldProduct = calc.yellowReward > 0 ? PromotionService._findRewardProduct('gold') : null;
        const blackProduct = calc.blackReward > 0 ? PromotionService._findRewardProduct('black') : null;
        const productId = goldProduct?.id || blackProduct?.id || defaultProduct?.id || null;

        insertStmt.run(cust.id, month, year, calc.totalReward, calc.yellowReward, calc.blackReward, calc.mode, tierName, productId);
        results.created.push({ id: cust.id, name: cust.name, liters: liters.total, yellow: liters.yellow, black: liters.black, reward: calc.totalReward, yellowReward: calc.yellowReward, blackReward: calc.blackReward, mode: calc.mode, tier: tierName });
      }
    });

    txn();

    logger.info(`[AUTO-GENERATE] month=${month}/${year}: created=${results.created.length}, skipped_existing=${results.skipped_existing.length}, skipped_newcustomer=${results.skipped_newcustomer.length}, skipped_lowvolume=${results.skipped_lowvolume.length}`);

    res.json({
      success: true,
      data: {
        month, year,
        created_count: results.created.length,
        created: results.created,
        skipped_existing_count: results.skipped_existing.length,
        skipped_existing: results.skipped_existing,
        skipped_newcustomer_count: results.skipped_newcustomer.length,
        skipped_newcustomer: results.skipped_newcustomer,
        skipped_lowvolume_count: results.skipped_lowvolume.length,
        skipped_lowvolume: results.skipped_lowvolume
      }
    });
  } catch (e) {
    try { logger.error('auto-generate reward error:', e); } catch (_) {}
    res.status(500).json({ success: false, error: e.message });
  }
});

module.exports = router;
