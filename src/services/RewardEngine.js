/**
 * RewardEngine.js — Tang nghiep vu: giai quyet quyen loi thuong + ap dung
 * kha truot bia thuong vao don hang theo cong thuc chuan.
 *
 * SSOT cong thuc: `src/services/rewardDeduction.js`.
 * SSOT chinh sach thuong: `PromotionService` (src/services/index.js).
 *
 * Luong:
 *   1. `resolveEntitlements(customerId)` -> xac dinh quyen loi thuong (vang/den).
 *   2. `applyToOrderItems(items, entitlements)` -> tra ve ke hoach moi item
 *      voi: quantity (dat), paid_quantity (tinh tien), reward_quantity (thuong giao).
 *   3. `buildRewardSaleItems(...)` -> ghep don hinh thuong cho don khong dat loai bia.
 *
 * ⚠️ NGUYEN TAC: bia thuong nằm BEN TRONG so luong giao.
 *   - `quantity`      = so luong khach DAT (khong cong thuong).
 *   - `paid_quantity` = so luong TINH TIEN (ordered - rewardApplied).
 *   - `reward_quantity` = luong thuong GIAO thuc te.
 *   - `deliver_kegs`  = tong so luong GIAO = SUM(quantity) + phan thuong
 *     vuot qua so luong dat (rewardDelivered - rewardApplied).
 *
 * @module RewardEngine
 */

const db = require('../../database');
const { computeOrderRewardPlan } = require('./rewardDeduction');
const logger = require('../utils/logger');

class RewardEngine {
  /**
   * Xac dinh quyen loi thuong cua khach theo thang tra thuong.
   * Tra ve { eligible, yellowReward, blackReward, totalReward, tier, month, year }.
   * Khong tu gan thuong vao don — chi tra quyen loi.
   */
  static resolveEntitlements(customerId, options) {
    if (!customerId) {
      return { eligible: false, yellowReward: 0, blackReward: 0, totalReward: 0, tier: null, month: null, year: null };
    }
    // Lazy require de tranh vong lap require voi PromotionService.
    const { PromotionService } = require('./index');
    let info;
    try {
      info = PromotionService.getRewardForPrevMonth(customerId, options);
    } catch (e) {
      logger.error('[RewardEngine] resolveEntitlements error:', e.message);
      return { eligible: false, yellowReward: 0, blackReward: 0, totalReward: 0, tier: null, month: null, year: null };
    }
    if (!info || !info.eligible) {
      return {
        eligible: false,
        yellowReward: 0,
        blackReward: 0,
        totalReward: 0,
        tier: (info && info.tier) || null,
        month: (info && info.rewardMonth) || null,
        year: (info && info.rewardYear) || null,
      };
    }
    return {
      eligible: true,
      yellowReward: Number(info.yellowReward) || 0,
      blackReward: Number(info.blackReward) || 0,
      totalReward: Number(info.rewardLiters) || 0,
      tier: info.tier || null,
      month: info.rewardMonth || null,
      year: info.rewardYear || null,
      mode: info.mode || null,
    };
  }

  /**
   * Phan loai bia theo ten san pham (vang/den).
   * Dung chung quy tac voi PromotionService.classifyBeer.
   */
  static classifyBeer(productName) {
    if (!productName) return 'gold';
    const name = String(productName).toLowerCase();
    const blackKeywords = ['guinness', 'kilkenny', 'murphy', 'black', 'đen', 'smithwick'];
    return blackKeywords.some((k) => name.includes(k)) ? 'black' : 'gold';
  }

  /**
   * Ap dung kha truot thuong cho danh sach san pham cua don.
   *
   * @param {Array<{productId:number, productName:string, quantity:number, price:number, type?:string}>} items
   * @param {{ yellowReward:number, blackReward:number }} entitlements
   * @returns {{ items: Array<Object>, totals: Object }}
   */
  static applyToOrderItems(items, entitlements) {
    const prepared = (items || []).map((it) => {
      const type = it.type || 'keg';
      const beerType = type === 'pet' ? 'none' : RewardEngine.classifyBeer(it.productName);
      return {
        productId: it.productId,
        productName: it.productName || '',
        type: type,
        beerType: beerType,
        quantity: Math.max(0, Number(it.quantity) || 0),
        price: Math.max(0, Number(it.price) || 0),
      };
    });

    const plan = computeOrderRewardPlan(prepared, entitlements);

    // PET khong duoc huong thuong theo chinh sach hien hanh.
    const finalItems = plan.items.map((it) => {
      if (it.beerType === 'none') {
        const qty = Math.max(0, Number(it.quantity) || 0);
        return {
          ...it,
          beerType: 'none',
          paidQuantity: qty,
          purchasedQuantity: qty,
          deliveredQuantity: qty,
          rewardQuantity: 0,
          rewardApplied: 0,
        };
      }
      return it;
    });

    const totals = finalItems.reduce(
      (acc, it) => {
        acc.ordered += it.quantity;
        acc.rewardDelivered += it.rewardQuantity;
        acc.delivered += it.deliveredQuantity;
        acc.payable += it.paidQuantity;
        acc.purchased += it.purchasedQuantity;
        acc.revenue += it.paidQuantity * it.price;
        return acc;
      },
      { ordered: 0, rewardDelivered: 0, delivered: 0, payable: 0, purchased: 0, revenue: 0 }
    );

    return { items: finalItems, totals };
  }

  /**
   * Ghi nhan da tra thuong cho khach trong thang (idempotent).
   *
   * ⚠️ Mô hình mới: thuong DA duoc ap dung ngay trong don (qua
   * `applyToOrderItems`). Block nay CHI ghi nhan "da tra" de:
   *   - Khong tra thuong 2 lan cho cung 1 thang.
   *   - Bao cao thuong / customer history phan anh dung.
   * KHONG tao them sale_item, KHONG cong them stock, KHONG cong cong no.
   *
   * @param {number} customerId
   * @param {number} saleId
   * @param {{ yellowReward:number, blackReward:number, tier?:string, month:number, year:number, source?:string }} info
   * @returns {{ success:boolean, error?:string }}
   */
  static recordClaim(customerId, saleId, info) {
    const month = info.month;
    const year = info.year;
    const yellow = Number(info.yellowReward) || 0;
    const black = Number(info.blackReward) || 0;
    const total = yellow + black;
    if (total <= 0) return { success: false, error: 'Khong co thuong de ghi nhan' };

    // ⚠️ QUAN TRỌNG (2026-12-01): note PHẢI dùng "tháng" (có dấu).
    //   Mọi query chống trả thưởng trùng tìm `LIKE '%tháng M/Y%'`
    //   (`routes/api/sales.js`, `src/services/index.js`, `routes/api/promotions.js`,
    //   `src/services/saleDelete.js`). Trước đây note ghi "thang" (không dấu)
    //   → KHÔNG match → cùng 1 tháng bị trả thưởng nhiều lần.
    const noteLabel = info.source === 'NEW_SHOP_BONUS' ? 'Thưởng quán mới' : 'thưởng sản lượng';
    const noteSuffix = yellow > 0 && black > 0 ? ` (${yellow}L vàng + ${black}L đen)` : '';
    const note = `Trả ${noteLabel} tháng ${month}/${year} - tự động qua hóa đơn đầu tiên${noteSuffix}`;

    const tx = db.transaction(() => {
      // Idempotent: chi ghi 1 lan cho moi thang.
      const existing = db
        .prepare('SELECT COUNT(*) as cnt FROM reward_history WHERE customer_id = ? AND note LIKE ?')
        .get(customerId, `%tháng ${month}/${year}%`);
      if (existing && existing.cnt > 0) {
        return { success: false, error: 'Da ghi nhan thuong cho thang nay' };
      }

      db.prepare(
        `INSERT INTO reward_history (customer_id, reward_tier, reward_liters, reward_yellow_liters, reward_black_liters, note)
         VALUES (?, ?, ?, ?, ?, ?)`
      ).run(customerId, info.tier || `BONUS_${total}L`, total, yellow, black, note);

      // Cap nhat customer_monthly_stats (thang tra thuong).
      const existingStats = db
        .prepare('SELECT * FROM customer_monthly_stats WHERE customer_id = ? AND year = ? AND month = ?')
        .get(customerId, year, month);
      if (existingStats) {
        db.prepare(
          `UPDATE customer_monthly_stats SET
             reward_claimed = 1,
             reward_claimed_at = CURRENT_TIMESTAMP,
             reward_claimed_liters = ?,
             reward_claimed_sale_id = ?,
             updated_at = CURRENT_TIMESTAMP
           WHERE id = ?`
        ).run(total, saleId, existingStats.id);
      } else {
        db.prepare(
          `INSERT INTO customer_monthly_stats
             (customer_id, year, month, reward_claimed, reward_claimed_at, reward_claimed_liters, reward_claimed_sale_id)
           VALUES (?, ?, ?, 1, CURRENT_TIMESTAMP, ?, ?)`
        ).run(customerId, year, month, total, saleId);
      }

      // Xoa pending reward (thuong da duoc tra trong don nay).
      db.prepare('DELETE FROM pending_rewards WHERE customer_id = ? AND reward_month = ? AND reward_year = ?')
        .run(customerId, month, year);

      // Danh dau khach da nhan thuong.
      db.prepare('UPDATE customers SET reward_claimed = 1, reward_claimed_at = CURRENT_TIMESTAMP WHERE id = ?')
        .run(customerId);

      // ── Đánh dấu ĐƠN HÀNG đã trả thưởng ────────────────────────────────
      // ⚠️ QUAN TRỌNG (2026-12-01): cơ chế cũ (`PromotionService.attachRewardToSale`)
      //    set `sales.promo_type` + `reward_liters_used` + `note`. Nếu thiếu:
      //      - Báo cáo "đã trả thưởng" (`routes/reportData.js`) không thấy đơn
      //      - `PUT /api/sales/:id` không chặn sửa đơn đã gắn thưởng
      //      - `DuplicateSaleCheck` không nhận ra đơn thưởng
      //    → phải giữ tương thích.
      const salePromoType = info.source === 'NEW_SHOP_BONUS' ? 'NEW_SHOP_BONUS' : 'MONTHLY_BONUS';
      db.prepare(`
        UPDATE sales SET
          promo_type = ?,
          reward_liters_used = ?,
          note = COALESCE(note, '') || ' | ' || ?
        WHERE id = ?
      `).run(salePromoType, total, note, saleId);

      return { success: true };
    });

    try {
      return tx();
    } catch (e) {
      logger.error('[RewardEngine] recordClaim error:', e.message);
      return { success: false, error: e.message };
    }
  }

  /**
   * Tong so luong THUC TE GIAO (dung cho deliver_kegs va xuat kho).
   *
   * = SUM(so luong dat cua san pham keg)
   * + phan thuong VUOT qua so luong dat (thuong lon hon so luong dat).
   *
   * @param {Array<Object>} plannedItems
   * @returns {number}
   */
  static computeDeliveredKegs(plannedItems) {
    return (plannedItems || []).reduce((sum, it) => {
      if (it.type === 'pet') return sum;
      return sum + (Number(it.deliveredQuantity) || 0);
    }, 0);
  }
}

module.exports = RewardEngine;
