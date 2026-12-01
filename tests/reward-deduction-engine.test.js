/**
 * Unit test cho rewardDeduction.js — cong thuc kha truot bia thuong.
 *
 * Bang test nghiep vu (dung luong):
 *   Quyen loi thuong: 20L vang + 20L den
 *   | Test | Dat vang | Dat den | Giao vang | Giao den | Tinh tien vang | Tinh tien den |
 *   | TC01 | 100 | 0  | 100 | 20 | 80 | 0 |
 *   | TC02 | 100 | 10 | 100 | 20 | 80 | 0 |
 *   | TC03 | 10  | 0  | 20  | 20 | 0  | 0 |
 *   | TC04 | 0   | 10 | 20  | 20 | 0  | 0 |
 *   | TC05 | 50  | 50 | 50  | 50 | 30 | 30 |
 *   | TC06 | 10  | 10 | 20  | 20 | 0  | 0 |
 *   | TC07 | 0   | 0  | 0   | 0  | 0  | 0 |
 */

const {
  computeRewardDeduction,
  computeOrderRewardPlan,
} = require('../src/services/rewardDeduction');

describe('computeRewardDeduction — cong thuc 1 san pham', () => {
  test('TC01: thuong 20 vang, dat 100 vang -> giao 100, tinh tien 80', () => {
    const r = computeRewardDeduction(100, 20);
    expect(r.orderedQuantity).toBe(100);
    expect(r.rewardEntitlement).toBe(20);
    expect(r.rewardApplied).toBe(20);
    expect(r.rewardDelivered).toBe(20);
    expect(r.payableQuantity).toBe(80);
    expect(r.deliveredQuantity).toBe(100);
    expect(r.purchasedQuantity).toBe(80);
  });

  test('TC03: thuong 20 vang, dat 10 vang -> giao 20, tinh tien 0', () => {
    const r = computeRewardDeduction(10, 20);
    expect(r.rewardApplied).toBe(10);
    expect(r.rewardDelivered).toBe(20);
    expect(r.payableQuantity).toBe(0);
    expect(r.deliveredQuantity).toBe(20);
    expect(r.purchasedQuantity).toBe(0);
  });

  test('thuong bang dung so luong dat -> tinh tien 0, giao bang dat', () => {
    const r = computeRewardDeduction(20, 20);
    expect(r.rewardApplied).toBe(20);
    expect(r.payableQuantity).toBe(0);
    expect(r.deliveredQuantity).toBe(20);
    expect(r.purchasedQuantity).toBe(0);
  });

  test('khong co thuong -> giao = dat, tinh tien = dat', () => {
    const r = computeRewardDeduction(50, 0);
    expect(r.rewardApplied).toBe(0);
    expect(r.rewardDelivered).toBe(0);
    expect(r.payableQuantity).toBe(50);
    expect(r.deliveredQuantity).toBe(50);
    expect(r.purchasedQuantity).toBe(50);
  });

  test('khong dat -> giao = thuong, tinh tien 0', () => {
    const r = computeRewardDeduction(0, 20);
    expect(r.rewardApplied).toBe(0);
    expect(r.rewardDelivered).toBe(20);
    expect(r.payableQuantity).toBe(0);
    expect(r.deliveredQuantity).toBe(20);
    expect(r.purchasedQuantity).toBe(0);
  });

  test('TC07: khong dat, khong thuong -> tat ca 0', () => {
    const r = computeRewardDeduction(0, 0);
    expect(r.rewardApplied).toBe(0);
    expect(r.rewardDelivered).toBe(0);
    expect(r.payableQuantity).toBe(0);
    expect(r.deliveredQuantity).toBe(0);
    expect(r.purchasedQuantity).toBe(0);
  });

  test('khong bao gio sinh so luong am', () => {
    const cases = [[-5, 20], [10, -3], [-1, -1], [0, -10]];
    cases.forEach(([o, e]) => {
      const r = computeRewardDeduction(o, e);
      expect(r.payableQuantity).toBeGreaterThanOrEqual(0);
      expect(r.deliveredQuantity).toBeGreaterThanOrEqual(0);
      expect(r.rewardDelivered).toBeGreaterThanOrEqual(0);
      expect(r.purchasedQuantity).toBeGreaterThanOrEqual(0);
    });
  });

  test('khong cong thuong 2 lan: rewardApplied luon <= ordered', () => {
    const r = computeRewardDeduction(30, 40);
    expect(r.rewardApplied).toBe(30);
    expect(r.rewardApplied).toBeLessThanOrEqual(r.orderedQuantity);
  });
});
