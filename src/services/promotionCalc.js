/**
 * promotionCalc.js — SINGLE SOURCE OF TRUTH cho logic khuyến mãi bia inox
 *
 * Mục đích: Gom toàn bộ logic tính thưởng theo sản lượng bia vàng/đen vào 1 module duy nhất.
 * Backend và Frontend đều dùng function `calculatePromotion()` trong file này.
 *
 * QUY TẮC (đã chốt với user):
 *   - 2 loại sản lượng: yellowVolume (bia vàng), blackVolume (bia đen)
 *   - totalVolume = yellowVolume + blackVolume
 *   - 2 mốc: 300L → 20L, 500L → 40L (không cộng dồn)
 *
 *   TRƯỜNG HỢP A — Chỉ mua bia vàng (yellowVolume > 0 && blackVolume <= 0):
 *     - yellowVolume < 300           → không thưởng
 *     - 300 ≤ yellowVolume < 500    → 20L vàng
 *     - yellowVolume ≥ 500          → 40L vàng
 *
 *   TRƯỜNG HỢP B — Chỉ mua bia đen (blackVolume > 0 && yellowVolume <= 0):
 *     - blackVolume < 300           → không thưởng
 *     - 300 ≤ blackVolume < 500     → 20L đen
 *     - blackVolume ≥ 500           → 40L đen
 *     ⇒ Phần thưởng là BIA ĐEN (không phải bia vàng như logic cũ)
 *
 *   TRƯỜNG HỢP C1 — Mua cả 2 loại, cả 2 đều ≥ 300L:
 *     ⇒ Tách riêng theo từng loại (SEPARATE):
 *       - Bia vàng: 300 ≤ <500 → 20L vàng; ≥ 500 → 40L vàng
 *       - Bia đen:  300 ≤ <500 → 20L đen;  ≥ 500 → 40L đen
 *
 *   TRƯỜNG HỢP C2 — Mua cả 2 loại nhưng KHÔNG cùng ≥ 300L:
 *     ⇒ Tách riêng từng loại trước (loại đạt mốc thì thưởng theo loại đó):
 *       - Bia vàng: ≥ 300 → 20L vàng; ≥ 500 → 40L vàng
 *       - Bia đen:  ≥ 300 → 20L đen;  ≥ 500 → 40L đen
 *     ⇒ Nếu cả 2 đều < 300L → cộng tổng hỗn hợp, thưởng BIA VÀNG:
 *       - total < 300          → không thưởng
 *       - 300 ≤ total < 500    → 20L vàng
 *       - total ≥ 500          → 40L vàng
 *
 * KHÔNG TÍNH QUÀ TẶNG VÀO SẢN LƯỢNG MUA.
 *
 * Module này là pure (không phụ thuộc DB), để có thể import từ bất kỳ đâu:
 *   - Backend: routes/api/promotions.js, PromotionService, routes/reportData.js, routes/dashboard.js
 *   - Frontend: copy y nguyên function này (có thể dùng shared module qua build).
 */

// ────────────────────────────────────────────────────────────
// CONSTANTS
// ────────────────────────────────────────────────────────────

const DEFAULT_THRESHOLDS = {
  lowThreshold: 300,
  lowReward: 20,
  highThreshold: 500,
  highReward: 40,
};
const TIER_THRESHOLDS = [DEFAULT_THRESHOLDS.lowThreshold, DEFAULT_THRESHOLDS.highThreshold];
const TIER_REWARDS = {
  [DEFAULT_THRESHOLDS.lowThreshold]: DEFAULT_THRESHOLDS.lowReward,
  [DEFAULT_THRESHOLDS.highThreshold]: DEFAULT_THRESHOLDS.highReward,
};

function resolveThresholds(input) {
  const src = input || {};
  return {
    lowThreshold: src.lowThreshold == null ? DEFAULT_THRESHOLDS.lowThreshold : Number(src.lowThreshold),
    lowReward: src.lowReward == null ? DEFAULT_THRESHOLDS.lowReward : Number(src.lowReward),
    highThreshold: src.highThreshold == null ? DEFAULT_THRESHOLDS.highThreshold : Number(src.highThreshold),
    highReward: src.highReward == null ? DEFAULT_THRESHOLDS.highReward : Number(src.highReward),
  };
}

const REWARD_MODES = {
  NONE: 'NONE',
  YELLOW_ONLY: 'YELLOW_ONLY',
  BLACK_ONLY: 'BLACK_ONLY',
  SEPARATE: 'SEPARATE',
  MIXED: 'MIXED'
};

/**
 * Tính mức thưởng 1 loại bia theo sản lượng đơn lẻ.
 * @param {number} volume - Sản lượng (yellow hoặc black)
 * @returns {number} 0, 20, hoặc 40
 */
function tierReward(volume, thresholds) {
  const t = resolveThresholds(thresholds);
  if (volume >= t.highThreshold) return t.highReward;
  if (volume >= t.lowThreshold) return t.lowReward;
  return 0;
}

/**
 * Hàm tính khuyến mãi CHÍNH - Single Source of Truth.
 *
 * @param {number} yellowVolume - Tổng lít bia vàng mua hợp lệ (đã loại bỏ quà tặng)
 * @param {number} blackVolume - Tổng lít bia đen mua hợp lệ (đã loại bỏ quà tặng)
 * @returns {{
 *   mode: 'NONE'|'YELLOW_ONLY'|'BLACK_ONLY'|'SEPARATE'|'MIXED',
 *   yellowReward: number,
 *   blackReward: number,
 *   totalReward: number
 * }}
 */
function calculatePromotion(yellowVolume, blackVolume, thresholds) {
  const t = resolveThresholds(thresholds);
  const y = Math.max(0, Number(yellowVolume) || 0);
  const b = Math.max(0, Number(blackVolume) || 0);
  const total = y + b;

  // Không có sản lượng
  if (y <= 0 && b <= 0) {
    return { mode: REWARD_MODES.NONE, yellowReward: 0, blackReward: 0, totalReward: 0 };
  }

  // TRƯỜNG HỢP A — Chỉ bia vàng
  if (y > 0 && b <= 0) {
    const yReward = tierReward(y, t);
    return {
      mode: REWARD_MODES.YELLOW_ONLY,
      yellowReward: yReward,
      blackReward: 0,
      totalReward: yReward
    };
  }

  // TRƯỜNG HỢP B — Chỉ bia đen
  if (b > 0 && y <= 0) {
    const bReward = tierReward(b, t);
    return {
      mode: REWARD_MODES.BLACK_ONLY,
      yellowReward: 0,
      blackReward: bReward,
      totalReward: bReward
    };
  }

  // CÓ MUA CẢ HAI (y > 0 && b > 0)
  // C1 — Cả 2 đều ≥ 300L → tách riêng từng loại
  if (y >= t.lowThreshold && b >= t.lowThreshold) {
    const yReward = tierReward(y, t);
    const bReward = tierReward(b, t);
    return {
      mode: REWARD_MODES.SEPARATE,
      yellowReward: yReward,
      blackReward: bReward,
      totalReward: yReward + bReward
    };
  }

  // C2 — Mua cả 2 nhưng không cùng ≥ 300L
  // Bước 1: Tách riêng từng loại
  // Bước 2: Nếu một loại đạt 300→20, kiểm tra thêm tổng hỗn hợp:
  //         - Nếu tổng ≥ 500 và CHỈ 1 loại đạt → thưởng 40L VÀNG (tiết kiệm hơn)
  //         - Nếu tổng 300-500 → giữ nguyên 20L theo loại đạt
  // Bước 3: Nếu cả 2 đều < 300L → dùng tổng hỗn hợp, thưởng bia vàng
  let yReward = tierReward(y, t);
  let bReward = tierReward(b, t);
  if (yReward > 0 || bReward > 0) {
    if (total >= t.highThreshold) {
      yReward = t.highReward;
      bReward = 0;
    }
    return {
      mode: REWARD_MODES.MIXED,
      yellowReward: yReward,
      blackReward: bReward,
      totalReward: yReward + bReward
    };
  }
  // Cả 2 đều < 300L → tính tổng, thưởng vàng
  const totalReward = tierReward(total, t);
  return {
    mode: REWARD_MODES.MIXED,
    yellowReward: totalReward,
    blackReward: 0,
    totalReward
  };
}

function cleanLiters(n) {
  const v = Math.round((Number(n) || 0) * 1000) / 1000;
  return Object.is(v, -0) ? 0 : v;
}

/**
 * Mốc nhắc/hiển thị kế tiếp theo TỔNG sản lượng tháng — đơn giản đúng 2 mốc:
 *   tổng < 300        → mốc 300L, còn thiếu (300 - tổng), thưởng 20L
 *   300 ≤ tổng < 500  → mốc 500L, còn thiếu (500 - tổng), thưởng 40L
 *   tổng ≥ 500        → đã đạt mốc cao nhất của nhắc nhở → không còn mốc
 * Không xét tách vàng/đen ở đây: tin nhắc chỉ nói tổng lít, khách mua loại
 * nào cũng tính vào tổng. (calculatePromotion vẫn giữ nguyên logic thưởng
 * thật theo từng loại; hàm này chỉ phục vụ nhắc nhở + thanh tiến trình.)
 */
function getNextTierProgress(yellowVolume, blackVolume, thresholds) {
  const t = resolveThresholds(thresholds);
  const y = Math.max(0, cleanLiters(yellowVolume));
  const b = Math.max(0, cleanLiters(blackVolume));
  const total = cleanLiters(y + b);
  const cur = calculatePromotion(y, b, t);

  let nextThreshold = null;
  let nextReward = cur.totalReward;
  if (total < t.lowThreshold) {
    nextThreshold = t.lowThreshold;
    nextReward = t.lowReward;
  } else if (total < t.highThreshold) {
    nextThreshold = t.highThreshold;
    nextReward = t.highReward;
  }

  return {
    nextThreshold,
    litersToNext: nextThreshold ? cleanLiters(nextThreshold - total) : 0,
    currentReward: cur.totalReward,
    nextReward,
  };
}

/**
 * Format label mô tả thưởng (cho UI/invoice).
 * @param {{ yellowReward: number, blackReward: number, mode: string }} calcResult
 * @returns {string} "Không thưởng" | "20L Bia Vàng" | "20L Bia Đen" | "20L Bia Vàng + 20L Bia Đen" | "40L Bia Vàng" | ...
 */
function formatRewardLabel(calcResult) {
  if (!calcResult) return 'Không thưởng';
  const { yellowReward, blackReward } = calcResult;
  if (yellowReward === 0 && blackReward === 0) return 'Không thưởng';

  const parts = [];
  if (yellowReward > 0) parts.push(`${yellowReward}L Bia Vàng`);
  if (blackReward > 0) parts.push(`${blackReward}L Bia Đen`);
  return parts.join(' + ');
}

// ────────────────────────────────────────────────────────────
// EXPORTS
// ────────────────────────────────────────────────────────────
module.exports = {
  calculatePromotion,
  formatRewardLabel,
  getNextTierProgress,
  tierReward,
  TIER_THRESHOLDS,
  TIER_REWARDS,
  REWARD_MODES
};