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

/**
 * Tính tier tiếp theo cho mục đích hiển thị progress.
 *
 * @param {number} yellowVolume
 * @param {number} blackVolume
 * @returns {{ nextThreshold: number|null, litersToNext: number, isSeparate: boolean, isMixed: boolean }}
 */
function getNextTierProgress(yellowVolume, blackVolume, thresholds) {
  const t = resolveThresholds(thresholds);
  const y = Math.max(0, Number(yellowVolume) || 0);
  const b = Math.max(0, Number(blackVolume) || 0);
  const total = y + b;

  if (y > 0 && b > 0 && y >= t.lowThreshold && b >= t.lowThreshold) {
    const yTier = tierReward(y, t);
    const bTier = tierReward(b, t);
    if (yTier >= t.highReward && bTier >= t.highReward) {
      return { nextThreshold: null, litersToNext: 0, isSeparate: true, isMixed: false };
    }
    if (yTier < t.highReward) {
      return { nextThreshold: t.highThreshold, litersToNext: Math.max(0, t.highThreshold - y), isSeparate: true, isMixed: false };
    }
    if (bTier < t.highReward) {
      return { nextThreshold: t.highThreshold, litersToNext: Math.max(0, t.highThreshold - b), isSeparate: true, isMixed: false };
    }
    return { nextThreshold: null, litersToNext: 0, isSeparate: true, isMixed: false };
  }

  if (total < t.lowThreshold) {
    return { nextThreshold: t.lowThreshold, litersToNext: t.lowThreshold - total, isSeparate: false, isMixed: total > 0 };
  }
  if (total < t.highThreshold) {
    return { nextThreshold: t.highThreshold, litersToNext: t.highThreshold - total, isSeparate: false, isMixed: true };
  }
  return { nextThreshold: null, litersToNext: 0, isSeparate: false, isMixed: true };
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