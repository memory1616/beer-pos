/**
 * profitCalc — chuẩn hoá lợi nhuận từ 2027-01-01.
 * Công thức: profit = price*paidQuantity - cost_price*deliveredQuantity
 * (chi phí thưởng/tặng/đổi bù được trừ thay vì bỏ qua). Không đụng dữ liệu cũ.
 */
const profitCalc = require('../src/services/profitCalc');

describe('profitCalc.computeLineProfit', () => {
  test('đơn thường không thưởng: profit = (price-cost)*qty', () => {
    expect(profitCalc.computeLineProfit({ price: 20000, cost_price: 10000, quantity: 2, paidQuantity: 2, deliveredQuantity: 2 })).toBe(20000);
  });

  test('dòng có thưởng trong số đặt: trừ giá vốn phần thưởng đã giao', () => {
    // đặt 10, thưởng 5 -> paid 5, delivered 10
    expect(profitCalc.computeLineProfit({ price: 20000, cost_price: 10000, quantity: 10, paidQuantity: 5, deliveredQuantity: 10 })).toBe(0);
  });

  test('dòng thưởng riêng (isRewardRow): profit âm bằng chi phí giá vốn', () => {
    expect(profitCalc.computeLineProfit({ price: 0, cost_price: 10000, quantity: 0, paidQuantity: 0, deliveredQuantity: 3 })).toBe(-30000);
  });

  test('legacy delivered_quantity=0 -> fallback quantity', () => {
    expect(profitCalc.deliveredQuantityOf({ quantity: 4, delivered_quantity: 0 })).toBe(4);
    expect(profitCalc.deliveredQuantityOf({ quantity: 4, delivered_quantity: 7 })).toBe(7);
  });

  test('computeTotals khớp SUM từng dòng', () => {
    const items = [
      { price: 20000, cost_price: 10000, quantity: 10, paidQuantity: 5, deliveredQuantity: 10 },
      { price: 0, cost_price: 10000, quantity: 0, paidQuantity: 0, deliveredQuantity: 2 },
    ];
    expect(profitCalc.computeTotals(items)).toEqual({ total: 100000, profit: -20000 });
  });

  test('findBelowCostItems chỉ flag dòng tính tiền bán dưới vốn', () => {
    const items = [
      { productId: 1, price: 5000, cost_price: 10000, quantity: 2, paidQuantity: 2, deliveredQuantity: 2 },
      { productId: 2, price: 0, cost_price: 10000, quantity: 0, paidQuantity: 0, deliveredQuantity: 2 },
      { productId: 3, price: 20000, cost_price: 10000, quantity: 1, paidQuantity: 1, deliveredQuantity: 1 },
    ];
    const flagged = profitCalc.findBelowCostItems(items);
    expect(flagged).toHaveLength(1);
    expect(flagged[0].productId).toBe(1);
  });

  test('computeWeightedAvgCost: bình quân gia quyền, tồn 0 -> giá mới', () => {
    expect(profitCalc.computeWeightedAvgCost(100, 10000, 100, 12000)).toBe(11000);
    expect(profitCalc.computeWeightedAvgCost(0, 10000, 50, 12000)).toBe(12000);
    expect(profitCalc.computeWeightedAvgCost(-5, 10000, 50, 12000)).toBe(12000);
    expect(profitCalc.computeWeightedAvgCost(100, 10000, 0, 12000)).toBe(10000);
  });
});
