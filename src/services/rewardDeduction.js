/**
 * rewardDeduction.js — SINGLE SOURCE OF TRUTH cho logic khấu trừ bia thưởng.
 *
 * Mục đích: Gom công thức nghiệp vụ "bia thưởng nằm BÊN TRONG số lượng đặt"
 * vào 1 module duy nhất, dùng chung cho backend (Service/Route) và test.
 *
 * QUY TẮC NGHIỆP VỤ:
 *   Số lượng khách đặt là TỔNG nhu cầu giao. Bia thưởng được tính nằm
 *   BÊN TRONG số lượng giao đó, KHÔNG cộng thêm ngoài.
 *
 *   Ví dụ: khách được thưởng 20L vàng + 20L đen, đặt 100L vàng + 10L đen.
 *     - Giao 100L vàng (đủ số lượng đặt) + 20L đen (thưởng lớn hơn số đặt)
 *     - Tính tiền 80L vàng + 0L đen
 *     - Sản lượng mua: 80L vàng
 *     - Tổng xuất kho: 120L
 *
 *   Thưởng lớn hơn số lượng đặt (thưởng 40L vàng, đặt 10L vàng):
 *     - Giao đúng 40L vàng (KHÔNG giao thêm 10L)
 *     - Tính tiền 0L, sản lượng mua 0L, xuất kho 40L
 *
 * @module rewardDeduction
 */

/**
 * Tinh toan kha truot bia thuong cho MOT san pham.
 *
 * @param {number} orderedQuantity - So luong khach dat (tong nhu cau giao).
 * @param {number} rewardEntitlement - Quyen loi thuong duoc huong (theo loai bia).
 * @returns {{
 *   orderedQuantity: number,
 *   rewardEntitlement: number,
 *   rewardApplied: number,
 *   rewardDelivered: number,
 *   payableQuantity: number,
 *   deliveredQuantity: number,
 *   purchasedQuantity: number
 * }}
 */
function computeRewardDeduction(orderedQuantity, rewardEntitlement) {
  const ordered = Math.max(0, Number(orderedQuantity) || 0);
  const entitlement = Math.max(0, Number(rewardEntitlement) || 0);

  // Luong thuong thuc te dung de kha truot trong don (khong vuot qua so luong dat).
  const rewardApplied = Math.min(ordered, entitlement);

  // Phan tinh tien: ordered - entitlement (khong am).
  const payableQuantity = Math.max(0, ordered - entitlement);

  // Tong so luong giao thuc te: khong bao gio nho hon so luong dat,
  // va khong nho hon luong thuong duoc huong.
  const deliveredQuantity = Math.max(ordered, entitlement);

  // Luong thuong thuc te giao cho khach.
  const rewardDelivered = entitlement;

  // San luong mua duoc ghi nhan = phan tinh tien.
  const purchasedQuantity = payableQuantity;

  return {
    orderedQuantity: ordered,
    rewardEntitlement: entitlement,
    rewardApplied,
    rewardDelivered,
    payableQuantity,
    deliveredQuantity,
    purchasedQuantity,
  };
}

/**
 * Tinh toan ke hoach kha truot thuong cho CA DON hang.
 *
 * Moi san pham duoc xu ly DOC LAP: bia vang chi kha truot thuong vang,
 * bia den chi kha truot thuong den. Khong quy doi giua hai loai.
 *
 * @param {Array<{productId:number, quantity:number, price:number, beerType?:string}>} items
 * @param {{ yellowReward?:number, blackReward?:number }} entitlements
 * @returns {{
 *   items: Array<Object>,
 *   totals: { ordered, rewardDelivered, delivered, payable, purchased, revenue }
 * }}
 */
function computeOrderRewardPlan(items, entitlements) {
  const yellowReward = Math.max(0, Number(entitlements && entitlements.yellowReward) || 0);
  const blackReward = Math.max(0, Number(entitlements && entitlements.blackReward) || 0);

  const source = (items || []).map(function (item) {
    return {
      productId: item.productId,
      productName: item.productName || '',
      beerType: item.beerType === 'black' ? 'black' : (item.beerType === 'none' ? 'none' : 'yellow'),
      price: Math.max(0, Number(item.price) || 0),
      quantity: Math.max(0, Number(item.quantity) || 0),
    };
  });

  // ĐƠN KHÔNG CÓ BIA BOM (chỉ PET / rỗng) → KHÔNG áp dụng thưởng.
  // Chính sách hiện hành: thưởng chỉ áp dụng cho bia bom inox.
  const hasBeerItem = source.some(function (it) {
    return (it.beerType === 'yellow' || it.beerType === 'black') && it.quantity > 0;
  });
  if (!hasBeerItem) {
    return {
      items: source.map(function (it) {
        return {
          productId: it.productId,
          productName: it.productName,
          beerType: it.beerType,
          price: it.price,
          quantity: it.quantity,
          paidQuantity: it.quantity,
          rewardQuantity: 0,
          rewardApplied: 0,
          deliveredQuantity: it.quantity,
          purchasedQuantity: it.quantity,
          isRewardRow: false,
        };
      }),
      totals: {
        ordered: source.reduce((s, it) => s + it.quantity, 0),
        rewardDelivered: 0,
        delivered: source.reduce((s, it) => s + it.quantity, 0),
        payable: source.reduce((s, it) => s + it.quantity, 0),
        purchased: source.reduce((s, it) => s + it.quantity, 0),
        revenue: source.reduce((s, it) => s + it.quantity * it.price, 0),
      },
    };
  }

  // Phan bo thuong theo loai bia:
  //  - Bia vang chi kha truot thuong vang, bia den chi kha truot thuong den.
  //  - rewardApplied (kha truot trong don) <= so luong dat cua tung dong.
  //  - rewardDelivered (giao thuc te) = entitlement; phan chua kha truot duoc
  //    giao them tren dong dau tien cua loai do (KHONG cong vao so luong dat).
  const planned = source.map(function (it) {
    return {
      productId: it.productId,
      productName: it.productName,
      beerType: it.beerType,
      price: it.price,
      quantity: it.quantity,
      paidQuantity: it.quantity,
      rewardQuantity: 0,
      rewardApplied: 0,
      deliveredQuantity: it.quantity,
      purchasedQuantity: it.quantity,
      isRewardRow: false,
    };
  });

  ['yellow', 'black'].forEach(function (beerType) {
    const entitlement = beerType === 'black' ? blackReward : yellowReward;
    if (entitlement <= 0) return;

    const idxList = [];
    planned.forEach(function (it, idx) {
      if (it.beerType === beerType) idxList.push(idx);
    });

    // Khach khong dat loai bia nay -> them MOT dong rieng chi de giao thuong
    // (productId = null: caller resolve san pham thuong tuong ung).
    if (idxList.length === 0) {
      planned.push({
        productId: null,
        productName: '',
        beerType: beerType,
        price: 0,
        quantity: 0,
        paidQuantity: 0,
        rewardQuantity: entitlement,
        rewardApplied: 0,
        deliveredQuantity: entitlement,
        purchasedQuantity: 0,
        isRewardRow: true,
      });
      return;
    }

    // Phan bo phan thuong KHA TRUOT (khong vuot qua so luong dat tung dong).
    let left = entitlement;
    idxList.forEach(function (idx) {
      if (left <= 0) return;
      const applied = Math.min(planned[idx].quantity, left);
      planned[idx].rewardApplied = applied;
      left = Math.max(0, left - applied);
    });

    // Phan thuong CHUA kha truot duoc (so luong dat nho hon thuong) ->
    // giao tren dong dau tien cua loai nay.
    const leftover = Math.max(0, left);
    planned[idxList[0]].rewardExtra = leftover;

    // Cap nhat cac dai luong theo cong thuc chuan.
    idxList.forEach(function (idx) {
      const it = planned[idx];
      const rewardDelivered = it.rewardApplied + (it.rewardExtra || 0);
      const calc = computeRewardDeduction(it.quantity, rewardDelivered);
      it.rewardQuantity = rewardDelivered;
      it.rewardApplied = calc.rewardApplied;
      it.payableQuantity = calc.payableQuantity;
      it.paidQuantity = calc.payableQuantity;
      it.deliveredQuantity = calc.deliveredQuantity;
      it.purchasedQuantity = calc.purchasedQuantity;
      delete it.rewardExtra;
    });
  });

  const totals = planned.reduce(function (acc, it) {
    acc.ordered += it.quantity;
    acc.rewardDelivered += it.rewardQuantity;
    acc.delivered += it.deliveredQuantity;
    acc.payable += it.paidQuantity;
    acc.purchased += it.purchasedQuantity;
    acc.revenue += it.paidQuantity * it.price;
    return acc;
  }, { ordered: 0, rewardDelivered: 0, delivered: 0, payable: 0, purchased: 0, revenue: 0 });

  return { items: planned, totals: totals };
}

module.exports = {
  computeRewardDeduction,
  computeOrderRewardPlan,
  /**
   * SQL fragment (SSOT) cho "số lượng TÍNH TIỀN" của một dòng `sale_items`.
   *
   * Quy tắc:
   *   - Dòng CÓ THƯỞNG (`reward_source` khác NULL hoặc `reward_quantity` > 0):
   *     dùng `paid_quantity` (có thể = 0 khi bị thưởng trọn).
   *   - Dòng THƯỜNG: `paid_quantity` nếu khác 0, ngược lại fallback về
   *     `quantity` (dữ liệu legacy chưa được gán `paid_quantity`).
   *
   * ⚠️ Không dùng `COALESCE(paid_quantity, quantity)` vì cột có DEFAULT 0
   *    → NULL không bao giờ xảy ra → mọi dòng legacy sẽ ra 0.
   */
  PAID_QUANTITY_SQL:
    'CASE WHEN si.reward_source IS NOT NULL OR COALESCE(si.reward_quantity, 0) > 0 ' +
    'THEN COALESCE(si.paid_quantity, 0) ' +
    'ELSE COALESCE(NULLIF(si.paid_quantity, 0), si.quantity) END',
};
