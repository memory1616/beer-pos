
const {
  computeRewardDeduction,
  computeOrderRewardPlan,
} = require('../src/services/rewardDeduction');

describe('computeOrderRewardPlan — ca don hang (bang test nghiep vu)', () => {
  const R = { yellowReward: 20, blackReward: 20 };

  const plan = (yellowQty, blackQty) =>
    computeOrderRewardPlan(
      [
        { productId: 1, productName: 'Bia Vang', beerType: 'yellow', quantity: yellowQty, price: 30000 },
        { productId: 2, productName: 'Bia Den', beerType: 'black', quantity: blackQty, price: 35000 },
      ],
      R
    );

  test('TC01: dat 100 vang, 0 den -> giao 100 vang + 20 den, tinh tien 80 vang', () => {
    const p = plan(100, 0);
    const y = p.items[0];
    const b = p.items[1];
    expect(y.deliveredQuantity).toBe(100);
    expect(y.paidQuantity).toBe(80);
    expect(b.deliveredQuantity).toBe(20);
    expect(b.paidQuantity).toBe(0);
    expect(p.totals.ordered).toBe(100);
    expect(p.totals.delivered).toBe(120);
    expect(p.totals.purchased).toBe(80);
    expect(p.totals.rewardDelivered).toBe(40);
  });

  test('TC02: dat 100 vang + 10 den -> giao 100 vang + 20 den, tinh tien 80 vang', () => {
    const p = plan(100, 10);
    expect(p.items[0].deliveredQuantity).toBe(100);
    expect(p.items[0].paidQuantity).toBe(80);
    expect(p.items[1].deliveredQuantity).toBe(20);
    expect(p.items[1].paidQuantity).toBe(0);
    expect(p.totals.ordered).toBe(110);
    expect(p.totals.delivered).toBe(120);
    expect(p.totals.purchased).toBe(80);
  });

  test('TC03: dat 10 vang -> giao 20 vang + 20 den, tinh tien 0', () => {
    const p = plan(10, 0);
    expect(p.items[0].deliveredQuantity).toBe(20);
    expect(p.items[0].paidQuantity).toBe(0);
    expect(p.items[1].deliveredQuantity).toBe(20);
    expect(p.items[1].paidQuantity).toBe(0);
    expect(p.totals.purchased).toBe(0);
  });

  test('TC04: dat 0 vang + 10 den -> giao 20 vang + 20 den, tinh tien 0', () => {
    const p = plan(0, 10);
    expect(p.items[0].deliveredQuantity).toBe(20);
    expect(p.items[1].deliveredQuantity).toBe(20);
    expect(p.totals.purchased).toBe(0);
  });

  test('TC05: dat 50 vang + 50 den -> giao 50 + 50, tinh tien 30 + 30', () => {
    const p = plan(50, 50);
    expect(p.items[0].deliveredQuantity).toBe(50);
    expect(p.items[0].paidQuantity).toBe(30);
    expect(p.items[1].deliveredQuantity).toBe(50);
    expect(p.items[1].paidQuantity).toBe(30);
    expect(p.totals.purchased).toBe(60);
  });

  test('TC06: dat 10 vang + 10 den -> giao 20 + 20, tinh tien 0', () => {
    const p = plan(10, 10);
    expect(p.items[0].deliveredQuantity).toBe(20);
    expect(p.items[1].deliveredQuantity).toBe(20);
    expect(p.totals.purchased).toBe(0);
  });

  test('TC07: khong dat gi -> tat ca 0', () => {
    const p = plan(0, 0);
    expect(p.totals.ordered).toBe(0);
    expect(p.totals.delivered).toBe(0);
    expect(p.totals.purchased).toBe(0);
  });

  test('TC08: thuong 40 vang + 40 den, dat 10 vang -> giao 40 + 40, tinh tien 0, xuat kho 80', () => {
    const p = computeOrderRewardPlan(
      [
        { productId: 1, beerType: 'yellow', quantity: 10, price: 30000 },
        { productId: 2, beerType: 'black', quantity: 0, price: 35000 },
      ],
      { yellowReward: 40, blackReward: 40 }
    );
    expect(p.items[0].deliveredQuantity).toBe(40);
    expect(p.items[0].paidQuantity).toBe(0);
    expect(p.items[1].deliveredQuantity).toBe(40);
    expect(p.items[1].paidQuantity).toBe(0);
    expect(p.totals.delivered).toBe(80);
    expect(p.totals.purchased).toBe(0);
  });

  test('TC09: thuong 20+20, dat 100 vang + 100 den -> giao 100+100, tinh tien 80+80, xuat kho 200', () => {
    const p = plan(100, 100);
    expect(p.items[0].deliveredQuantity).toBe(100);
    expect(p.items[0].paidQuantity).toBe(80);
    expect(p.items[1].deliveredQuantity).toBe(100);
    expect(p.items[1].paidQuantity).toBe(80);
    expect(p.totals.delivered).toBe(200);
    expect(p.totals.purchased).toBe(160);
  });

  test('khong quy doi thuong giua vang va den', () => {
    const p = computeOrderRewardPlan(
      [
        { productId: 1, beerType: 'yellow', quantity: 100, price: 30000 },
        { productId: 2, beerType: 'black', quantity: 0, price: 35000 },
      ],
      { yellowReward: 20, blackReward: 20 }
    );
    // Thuong den khong duoc dung de kha truoc cho bia vang.
    expect(p.items[0].rewardQuantity).toBe(20);
    expect(p.items[0].paidQuantity).toBe(80);
    // Bia den khong dat nhung van duoc giao phan thuong den.
    expect(p.items[1].rewardQuantity).toBe(20);
    expect(p.items[1].paidQuantity).toBe(0);
  });

  test('chia thuong giua nhieu dong cung loai — khong dung lai phan da dung', () => {
    const p = computeOrderRewardPlan(
      [
        { productId: 1, beerType: 'yellow', quantity: 10, price: 30000 },
        { productId: 3, beerType: 'yellow', quantity: 10, price: 30000 },
      ],
      { yellowReward: 20, blackReward: 0 }
    );
    const used = p.items.reduce((s, i) => s + i.rewardQuantity, 0);
    expect(used).toBe(20);
    expect(p.totals.purchased).toBe(0);
  });

  test('doanh thu chi tinh tren phan tinh tien', () => {
    const p = plan(100, 10);
    // 80 vang * 30000 = 2 400 000; den tinh tien 0.
    expect(p.totals.revenue).toBe(80 * 30000);
  });
});
