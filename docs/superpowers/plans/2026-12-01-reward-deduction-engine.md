# Plan: Reward Deduction Engine (BEERPOS)

## Audit findings (Giai doan 1-2)

### Hien trang
- `sale_items` DA co cot: `paid_quantity`, `reward_quantity`, `reward_source`, `reward_month`, `reward_year`.
- `promotionCalc.js` = SSOT tinh thuong theo tier (300L->20L, 500L->40L), phan biet vang/den.
- `PromotionService.getRewardForPrevMonth()` tra quyen loi thuong (yellowReward, blackReward).
- `PromotionService.attachRewardToSale()` gan thuong vao don bang cach INSERT **row rieng** price=0, quantity=reward.

### Van de (gia doan 3 se sua)
1. Row rieng price=0 => `deliver_kegs` cong them reward => giao THUA so luong dat (vi du: dat 10L, thuong 20L => giao 30L thay vi 20L).
2. `si.price > 0` la dieu kien "tinh tien" => reward row price=0 bi loai khoi doanh thu OK, nhung `SUM(si.quantity)` cho san luong de dung `si.price > 0` nen OK; van de la bao cao `SUM(si.quantity)` bat ke price (routes/reportData.js:310) => tinh reward vao san luong.
3. Khong co `paid_quantity` duoc gan o duong tao don => khong phan biet duoc "so luong dat" voi "luong thuong" tren cung 1 row.
4. `deliver_kegs` = kegQuantity + promoFreeTotal => cong don thuong vao so luong dat.
5. UI hoa don khong hien thi so luong dat / thuong / giao / tinh tien rieng biet.

### Quyet dinh thiet ke
- **KHONG tach row**: giu 1 sale_item cho moi san pham, dung 3 cot de luu:
  - `quantity` = orderedQuantity (so luong dat)
  - `paid_quantity` = payableQuantity (so luong tinh tien)
  - `reward_quantity` = rewardDelivered (luong thuong giao)
- Cong thuc (SSOT moi) trong `src/services/rewardDeduction.js`:
  - `rewardApplied = min(ordered, entitlement)`
  - `payable = max(0, ordered - entitlement)`
  - `delivered = max(ordered, entitlement)`
  - `rewardDelivered = entitlement`
  - `purchased = payable`
- `deliver_kegs` = SUM(quantity) cua items keg (khong cong reward).
- Doanh thu = SUM(paid_quantity * price).
- San luong tich luy = SUM(paid_quantity).

## Files can sua
1. `src/services/rewardDeduction.js` (MOI) - SSOT cong thuc.
2. `routes/api/sales.js` - tao don, sua don, goc stats, sync-volume.
3. `src/services/index.js` - `attachRewardToSale` + cac query tinh san luong.
4. `src/services/saleDelete.js` - hoan kho + revert stats.
5. `src/services/DeliveryService.js` - expected_quantity = delivered.
6. `routes/reportData.js` - bao cao dung paid_quantity.
7. `public/js/sales.js` - hien thi hoa don theo 4 muc.
8. `database/migrations/073_reward_deduction_columns.js` (MOI) - backfill paid_quantity cho du lieu cu.
9. Tests.

## Test bang ghep san
TC01-TC09 + A-E trong `tests/reward-deduction-engine.test.js`.
