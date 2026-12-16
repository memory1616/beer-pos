# Chương trình khuyến mãi theo quy tắc — Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Chủ quán sửa được một danh sách chương trình, trong đó mua 20 thùng Bia Lon G8 thì đơn đang bán tặng thêm 1 thùng, còn quán mới và thưởng 300/500 lít giữ đúng số đang chạy.

**Architecture:** Máy tính thuần `promotionRules.js` quyết định số quà của quy tắc lặp và mốc. Thưởng vàng/đen vẫn đi qua `calculatePromotion`, chỉ đọc hai ngưỡng từ cơ sở dữ liệu. Đơn bán gọi khấu trừ tháng trước trước, rồi gắn quà tặng thêm lên số đã trả tiền. Trang cấu hình đọc cùng các bảng đó.

**Tech Stack:** Node, Express, better-sqlite3, Jest, trang `views/promo-settings.html`, `public/js/sales.js` dùng chung cho quầy và tài xế.

**Spec:** `docs/superpowers/specs/2026-12-15-promotion-rules-design.md`

## Global Constraints

- Không quy đổi lon sang thùng. Số nhân viên gõ là số đơn vị bán. Bia Lon G8 đếm bằng thùng.
- Quà tặng liền: mua 20 tính tiền 20, giao 21. Mua 40 tặng 2. Mua 19 tặng 0. Mua 45 tặng 2.
- Quà tháng sau vẫn nằm trong số đã đặt: đặt 100, quyền 20 → tính tiền 80, giao 100. Quyền lớn hơn số đặt thì giao bằng quyền và tính tiền 0.
- Tháng mở quán chỉ trả quán mới. Quán mở tháng 12 mua 300 lít: đơn đầu tháng 1 tặng 30 lít theo 10 tặng 1, không thêm 20 lít mốc 300. G8 vẫn tặng trên đơn của tháng đó.
- Trong một chương trình mốc chỉ lấy bậc cao nhất. 500 lít tặng 40, không tặng 20+40. Hai chương trình khác nhau thì cộng.
- Thùng tặng trừ kho, không tính tiền, không ghi công nợ, không cộng lít bình.
- Không tính lại đơn cũ. Không sửa migration đã áp dụng. Migration mới là `082`.
- Bảng `promotions` cũ không chứa chương trình bia.
- `customers.promotion_enabled = 0` tắt mọi chương trình. `new_shop_enabled = 0` chỉ tắt quán mới. `reward_enabled = 0` chỉ tắt thưởng sản lượng. Chương trình tạo sau này chỉ nhìn `promotion_enabled`.
- Ngày của chương trình trả tháng sau xét tháng phát sinh sản lượng. Hết hạn 31/12 thì sản lượng tháng 12 vẫn trả ở đơn đầu tháng 1 nếu chương trình còn bật. Tắt cờ trước đơn trả thì không trả. Chương trình tặng liền xét ngày của đơn.
- Sửa số thì đơn trả sắp tới dùng số mới. Đơn đã ghi `reward_history` không tính lại.
- Không làm phẳng thưởng vàng/đen thành hai chương trình. Các trường hợp hỗn hợp của `calculatePromotion` giữ nguyên, chỉ đổi khi bốn số 300, 20, 500, 40 đổi.
- Máy làm việc là PowerShell. Không dùng `&&` của bash. Commit bằng here-string, chỉ khi đang thực thi plan này.
- Không đẩy lên remote trừ khi chủ quán yêu cầu. Đẩy `main` là đưa BeerPOS lên máy thật.

## Review Focus

- Tháng mở quán, khách mua 300 lít bình và 20 thùng G8: đơn đầu tháng sau chỉ có quà quán mới cộng 1 thùng G8, không có 20 lít mốc 300. Test ở Task 6.
- 350 lít vàng + 200 lít đen (tổng 550) vẫn tặng 40 lít vàng, kể cả khi ngưỡng được đọc từ bảng. Test ở Task 2 và Task 5.
- Sửa đơn từ 40 thùng xuống 19 thùng thì quà từ 2 về 0 và số giao về 19. Test ở Task 6.
- Dòng tặng 1 thùng không làm 20 thùng đã mua thành 21 thùng để sinh thêm quà. Test ở Task 1 và Task 6.
- `promotion_enabled = 0` thì không tặng G8 dù chương trình đang bật. Test ở Task 1.

## File map

- Tạo `src/services/promotionRules.js` — tính lặp, mốc cao nhất, cửa sổ ngày, khách có được hưởng không. Không đọc DB.
- Sửa `src/services/promotionCalc.js` — `calculatePromotion` nhận ngưỡng tùy chọn, mặc định 300/20 và 500/40.
- Tạo `database/migrations/082_promo_programs.js` — bảng và ba chương trình ban đầu.
- Sửa `database/migration.js` và `database.js` — gọi migration 082 sau 081.
- Tạo `src/services/PromoProgramStore.js` — đọc và ghi chương trình.
- Tạo `src/services/immediateGift.js` — gắn quà tặng thêm lên dòng hàng.
- Sửa `src/services/index.js` — `getRewardForPrevMonth` đọc chương trình, giữ loại trừ tháng mở quán.
- Sửa `routes/api/sales.js` — lúc tạo và lúc sửa đơn, gọi quà tặng thêm sau `RewardEngine.applyToOrderItems`.
- Sửa `routes/api/promotions.js` — CRUD chương trình, `/quote`, và `PUT /settings` không còn ghi đè mốc bằng hằng số.
- Sửa `views/promo-settings.html` — danh sách chương trình thay hai khối khóa cứng.
- Sửa `public/js/sales.js` — hiện quà G8 từ `/api/promotions/quote` trước khi lưu. Quầy và tài xế dùng chung file này.

---

### Task 1: Máy tính quy tắc

**Files:**
- Create: `src/services/promotionRules.js`
- Test: `tests/promotion-rules.test.js`

**Interfaces:**
- Consumes: không có.
- Produces:
  - `measureOf(line, measures)` với `line.measure` là `'product' | 'keg_yellow' | 'keg_black' | 'keg_total'`.
  - `measures` là `{ productQty: { [productId: number]: number }, kegYellow: number, kegBlack: number, kegTotal: number }`.
  - `evaluateRepeat(tier, measures)` trả `{ times: number, gifts: Gift[] }`. `tier.buys[]` là `{ measure, productId, quantity }`. `tier.gifts[]` là `{ productId, beerColor, quantity }`. `times` là số nhỏ nhất của `Math.floor(đã có / cần)`. Thiếu một dòng thì `times = 0`. Quà nhân `times`.
  - `evaluateHighestTier(tiers, measures)` nhận `tiers` đã sắp `rank` tăng dần. Bậc nào cũng đủ mọi dòng mua thì lấy `rank` lớn nhất. Trả `{ tier, gifts }` hoặc `{ tier: null, gifts: [] }`. Không cộng quà của bậc thấp.
  - `earningMonthInWindow(year, month, startsOn, endsOn)` — `startsOn`/`endsOn` là `YYYY-MM-DD` hoặc null. Tháng giao với khoảng thì true. Khoảng trống thì true.
  - `instantInWindow(isoDate, startsOn, endsOn)` — ngày lịch của `isoDate` nằm trong khoảng, hai đầu tính cả.
  - `programApplies(program, customer, context)` — `context` là `{ isCreationMonth: boolean, orderDate: string | null, earningYear: number | null, earningMonth: number | null }`. `program` có `enabled`, `code`, `customerFlag`, `payTiming`, `startsOn`, `endsOn`.

- [ ] **Step 1: Write the failing test**

Tạo `tests/promotion-rules.test.js`. Các assertion đúng số của spec:

```javascript
const { evaluateRepeat, evaluateHighestTier, earningMonthInWindow, instantInWindow, programApplies } = require('../src/services/promotionRules');

test('20 thùng tặng 1, 19 tặng 0, 45 tặng 2', () => {
  const tier = { buys: [{ measure: 'product', productId: 8, quantity: 20 }], gifts: [{ productId: 8, beerColor: null, quantity: 1 }] };
  expect(evaluateRepeat(tier, measures(8, 20)).times).toBe(1);
  expect(evaluateRepeat(tier, measures(8, 19)).gifts).toEqual([]);
  expect(evaluateRepeat(tier, measures(8, 45)).gifts[0].quantity).toBe(2);
});

test('mua 10 A và 5 B, chỉ đủ B một lần thì tặng 1', () => {
  const tier = { buys: [
    { measure: 'product', productId: 1, quantity: 10 },
    { measure: 'product', productId: 2, quantity: 5 },
  ], gifts: [{ productId: 3, beerColor: null, quantity: 1 }] };
  const got = evaluateRepeat(tier, { productQty: { 1: 20, 2: 5 }, kegYellow: 0, kegBlack: 0, kegTotal: 0 });
  expect(got.times).toBe(1);
});

test('mốc 500 không cộng mốc 300', () => {
  const tiers = [
    { rank: 1, buys: [{ measure: 'keg_total', productId: null, quantity: 300 }], gifts: [{ productId: null, beerColor: 'gold', quantity: 20 }] },
    { rank: 2, buys: [{ measure: 'keg_total', productId: null, quantity: 500 }], gifts: [{ productId: null, beerColor: 'gold', quantity: 40 }] },
  ];
  expect(evaluateHighestTier(tiers, kegMeasures(500)).gifts[0].quantity).toBe(40);
  expect(evaluateHighestTier(tiers, kegMeasures(299)).tier).toBeNull();
});

test('hết hạn 31/12 vẫn nhận sản lượng tháng 12', () => {
  expect(earningMonthInWindow(2026, 12, null, '2026-12-31')).toBe(true);
  expect(earningMonthInWindow(2027, 1, null, '2026-12-31')).toBe(false);
  expect(instantInWindow('2026-12-31', null, '2026-12-31')).toBe(true);
  expect(instantInWindow('2027-01-01', null, '2026-12-31')).toBe(false);
});

test('tắt khuyến mãi khách thì G8 không áp', () => {
  const g8 = { enabled: 1, code: 'bia_lon_g8', customerFlag: null, payTiming: 'immediate', startsOn: null, endsOn: null };
  expect(programApplies(g8, { promotion_enabled: 0, new_shop_enabled: 1, reward_enabled: 1 }, { isCreationMonth: false, orderDate: '2026-12-16', earningYear: null, earningMonth: null })).toBe(false);
});

test('tháng mở quán chỉ quán mới, tháng sau chỉ thưởng sản lượng', () => {
  const shop = { enabled: 1, code: 'new_shop', customerFlag: 'new_shop_enabled', payTiming: 'next_month', startsOn: null, endsOn: null };
  const monthly = { enabled: 1, code: 'monthly_volume', customerFlag: 'reward_enabled', payTiming: 'next_month', startsOn: null, endsOn: null };
  const open = { isCreationMonth: true, orderDate: null, earningYear: 2026, earningMonth: 12 };
  expect(programApplies(shop, flags(1), open)).toBe(true);
  expect(programApplies(monthly, flags(1), open)).toBe(false);
  expect(programApplies(monthly, flags(1), { ...open, isCreationMonth: false })).toBe(true);
});
```

Helper `measures` và `flags` nằm trong file test. `gifts` rỗng khi `times = 0`, không trả quà số lượng 0.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx jest tests/promotion-rules.test.js --coverage=false`

Expected: FAIL vì module chưa có.

- [ ] **Step 3: Implement the functions in `src/services/promotionRules.js`**

Xuất đúng các hàm ở khối Interfaces. `programApplies` trả false khi `enabled !== 1`, khi `promotion_enabled === 0`, khi `customerFlag` trỏ tới cột khách đang bằng 0, khi `code === 'new_shop'` mà không phải tháng mở quán, khi `code === 'monthly_volume'` mà là tháng mở quán. `payTiming === 'immediate'` thì xét `instantInWindow(orderDate)`. `payTiming === 'next_month'` thì xét `earningMonthInWindow`. Chương trình khác hai `code` trên không bị loại theo tháng mở quán.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx jest tests/promotion-rules.test.js --coverage=false`

Expected: PASS

- [ ] **Step 5: Commit**

```powershell
git add src/services/promotionRules.js tests/promotion-rules.test.js
git commit -m "feat(promo): tinh lap va moc cao nhat"
```

---

### Task 2: Ngưỡng thưởng vàng/đen đọc từ ngoài

**Files:**
- Modify: `src/services/promotionCalc.js` (`calculatePromotion`, `tierReward`, `getNextTierProgress`)
- Test: `tests/promotion_calc.test.js`

**Interfaces:**
- Consumes: không.
- Produces: `calculatePromotion(yellowVolume, blackVolume, thresholds)`. `thresholds` mặc định `{ lowThreshold: 300, lowReward: 20, highThreshold: 500, highReward: 40 }`. Thiếu đối số thứ ba thì hành vi hiện tại. `getNextTierProgress` nhận cùng đối số thứ ba.

- [ ] **Step 1: Write the failing test**

Thêm vào `tests/promotion_calc.test.js` một test gọi `calculatePromotion(350, 200, { lowThreshold: 300, lowReward: 20, highThreshold: 500, highReward: 40 })` và kỳ vọng `yellowReward === 40`, `blackReward === 0`. Thêm một test đổi số thành `{ lowThreshold: 100, lowReward: 5, highThreshold: 200, highReward: 9 }` với sản lượng `(200, 0)` kỳ vọng `yellowReward === 9`. Các case sẵn có không truyền đối số thứ ba và không được sửa kỳ vọng.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx jest tests/promotion_calc.test.js --coverage=false`

Expected: FAIL ở test ngưỡng tùy chỉnh. Các case cũ vẫn PASS.

- [ ] **Step 3: Implement the optional third argument**

`tierReward` và nhánh hỗn hợp dùng `lowThreshold`, `lowReward`, `highThreshold`, `highReward` thay cho hằng số 300, 20, 500, 40. Không đổi thứ tự các nhánh vàng riêng, đen riêng, tách khi cả hai đạt ngưỡng thấp, hỗn hợp khi tổng đạt ngưỡng cao thì tặng vàng.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx jest tests/promotion_calc.test.js tests/promotion_edge_cases.test.js --coverage=false`

Expected: PASS

- [ ] **Step 5: Commit**

```powershell
git add src/services/promotionCalc.js tests/promotion_calc.test.js
git commit -m "feat(promo): nguong thuong vang den lay tu cau hinh"
```

---

### Task 3: Bảng chương trình và dữ liệu ban đầu

**Files:**
- Create: `database/migrations/082_promo_programs.js`
- Modify: `database/migration.js` (thêm `runPromoProgramsMigration` cạnh `runKegLossNotificationMigration`)
- Modify: `database.js` (gọi hàm đó ngay sau khối migration 081)
- Test: `tests/promo-programs-migration.test.js`

**Interfaces:**
- Consumes: `promotion_settings.new_shop_gold_buy`, `new_shop_gold_free`. Bảng `products` (`name`, `archived`).
- Produces các bảng:
  - `promo_programs`: `id`, `code` UNIQUE, `name`, `kind` (`repeat` | `tier` | `keg_color`), `pay_timing` (`immediate` | `next_month`), `delivery` (`extra` | `inside`), `enabled`, `starts_on`, `ends_on`, `customer_flag`, `sort_order`, `created_at`, `updated_at`.
  - `promo_tiers`: `id`, `program_id`, `rank`. Dùng cho `repeat` và `tier`.
  - `promo_buy_lines`: `id`, `tier_id`, `measure`, `product_id`, `quantity`.
  - `promo_gift_lines`: `id`, `tier_id`, `product_id`, `beer_color`, `quantity`.
  - `promo_color_thresholds`: `id`, `program_id`, `threshold`, `reward`, `sort_order`. Chỉ cho `keg_color`, đúng hai dòng.

- [ ] **Step 1: Write the failing test**

Test mở sqlite tạm, tạo `promotion_settings` một dòng và `products`, chạy `migration.up`. Kỳ vọng:

- Có chương trình `new_shop`: `kind = repeat`, `pay_timing = next_month`, `delivery = inside`, `customer_flag = new_shop_enabled`, một dòng mua `keg_total` bằng `new_shop_gold_buy`, một dòng tặng `beer_color = gold` bằng `new_shop_gold_free`.
- Có `monthly_volume`: `kind = keg_color`, `delivery = inside`, `customer_flag = reward_enabled`, hai ngưỡng 300→20 và 500→40.
- Có `bia_lon_g8`: `kind = repeat`, `pay_timing = immediate`, `delivery = extra`, `customer_flag` null, mua 20 tặng 1.
- Đúng một sản phẩm `archived = 0` tên chứa `bia lon g8` không phân biệt hoa thường thì `enabled = 1` và cả dòng mua lẫn dòng tặng trỏ `product_id` đó. Không có, hoặc nhiều hơn một, thì `enabled = 0` và `product_id` null.
- Chạy `up` lần hai không thêm chương trình. `up` không ghi vào bảng `sales`.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx jest tests/promo-programs-migration.test.js --coverage=false`

Expected: FAIL vì file migration chưa có.

- [ ] **Step 3: Implement migration 082 và chỗ gọi**

`up` tạo bảng nếu chưa có, seed bằng `INSERT` chỉ khi `code` chưa tồn tại. Tên hiển thị: `Quán mới`, `Thưởng tháng`, `Bia Lon G8`. `sort_order` lần lượt 1, 2, 3. Đăng ký runner trong `database/migration.js` và gọi từ `database.js` sau migration 081. Không sửa file migration cũ.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx jest tests/promo-programs-migration.test.js --coverage=false`

Expected: PASS

- [ ] **Step 5: Commit**

```powershell
git add database/migrations/082_promo_programs.js database/migration.js database.js tests/promo-programs-migration.test.js
git commit -m "feat(promo): seed ba chuong trinh khuyen mai"
```

---

### Task 4: Đọc và ghi chương trình

**Files:**
- Create: `src/services/PromoProgramStore.js`
- Test: `tests/promo-program-store.test.js`

**Interfaces:**
- Consumes: bảng của Task 3. Hàm của Task 1 không cần cho store.
- Produces:
  - `listPrograms(db)` trả mảng chương trình, mỗi phần tử gồm `tiers` (kèm `buys` và `gifts`) hoặc `colorThresholds` sắp theo `sort_order`.
  - `createProgram(db, input)` và `updateProgram(db, id, input)`.
  - `deleteProgram(db, id)` xóa chương trình và dòng con, không xóa `sales` hay `reward_history`.
  - `input` dùng tên cột ở Task 3. `kind = keg_color` bắt buộc đúng hai `colorThresholds` và không có `tiers`. `kind = repeat` bắt buộc đúng một tier. `kind = tier` bắt buộc ít nhất một tier, `rank` không trùng. Vi phạm thì ném lỗi, không ghi.

- [ ] **Step 1: Write the failing test**

Dùng sqlite tạm đã chạy migration 082. Assert `listPrograms` trả ba code. `updateProgram` đổi ngưỡng 500→40 thành 500→25 và lần `list` sau thấy 25. `deleteProgram` của G8 làm `list` còn hai chương trình, bảng `reward_history` nếu có một dòng thì vẫn còn. `createProgram` với `kind = repeat` và hai tier thì ném lỗi và không thêm dòng.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx jest tests/promo-program-store.test.js --coverage=false`

Expected: FAIL vì module chưa có.

- [ ] **Step 3: Implement `PromoProgramStore.js`**

Ghi trong transaction. `updateProgram` thay toàn bộ tier hoặc ngưỡng của chương trình đó, không đụng chương trình khác.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx jest tests/promo-program-store.test.js --coverage=false`

Expected: PASS

- [ ] **Step 5: Commit**

```powershell
git add src/services/PromoProgramStore.js tests/promo-program-store.test.js
git commit -m "feat(promo): doc va ghi danh sach chuong trinh"
```

---

### Task 5: Đơn đầu tháng sau đọc chương trình

**Files:**
- Modify: `src/services/index.js` (`getRewardForPrevMonth`, chỗ gọi `calculatePromotion` và `calculateNewShopMonthlyReward`)
- Test: `tests/newshop_monthly_reward.test.js`, `tests/promotion_first_month_reward.test.js`, thêm `tests/promo-payout-from-programs.test.js`

**Interfaces:**
- Consumes: `listPrograms`, `programApplies`, `evaluateRepeat`, `calculatePromotion(y, b, thresholds)`.
- Produces: `getRewardForPrevMonth(customerId)` vẫn trả `{ eligible, yellowReward, blackReward, rewardLiters, tier, rewardMonth, rewardYear, alreadyClaimed }`. Số lấy từ chương trình. Tháng mở quán chỉ chạy `new_shop`. Tháng khác chỉ chạy `monthly_volume`. Ghi `reward_history` và chống trùng `tháng M/Y` giữ nguyên.

- [ ] **Step 1: Write the failing test**

`tests/promo-payout-from-programs.test.js` dùng DB test đã có khách và đơn bình, sau migration 082:

- Khách tạo trong tháng sản lượng, mua 300 lít đã trả tiền: `getRewardForPrevMonth` ở tháng sau trả `yellowReward` bằng `floor(300 / 10) * 1 = 30`, `blackReward = 0`, không cộng 20.
- Khách tạo trước đó, 350 vàng và 200 đen: `yellowReward = 40`, `blackReward = 0`.
- Sửa ngưỡng cao thành 600→40, cùng sản lượng 550: không còn 40 vàng vì chưa tới 600. Không sửa đơn cũ.
- `reward_enabled = 0`: tháng sản lượng không thưởng. `new_shop_enabled = 0`: tháng mở quán không thưởng.
- Lần trả đầu tiên chọn sản phẩm vàng bằng `_findRewardProduct` thì lần `listPrograms` sau thấy `product_id` đó trên dòng tặng. Đơn đã có `reward_history` cho tháng đó không bị ghi lại.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx jest tests/promo-payout-from-programs.test.js --coverage=false`

Expected: FAIL vì payout vẫn đọc hằng số hoặc vẫn cộng mốc vào tháng mở quán.

- [ ] **Step 3: Implement the payout branch**

Xác định tháng sản lượng như hiện tại. Lấy chương trình qua `programApplies` với `isCreationMonth` đúng nghĩa `determinePromotionProgram` đang dùng (tháng `customers.created_at`). Quán mới: `evaluateRepeat` trên tổng lít bình đã trả tiền, quà `beer_color = gold` thành `yellowReward`. Thưởng tháng: dựng `thresholds` từ hai dòng `promo_color_thresholds` rồi gọi `calculatePromotion`. Không gọi cả hai cho cùng một tháng. Sản phẩm của dòng quà khi đơn không có sẵn hàng vẫn dùng `_findRewardProduct`. Nếu chương trình chưa ghi `product_id` cho màu đó, ghi id vừa chọn vào dòng tặng của chương trình.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx jest tests/promo-payout-from-programs.test.js tests/newshop_monthly_reward.test.js tests/promotion_first_month_reward.test.js --coverage=false`

Expected: PASS. Nếu test cũ giả định tháng mở quán còn nhận mốc 300, sửa kỳ vọng cho khớp spec đã duyệt, không sửa spec.

- [ ] **Step 5: Commit**

```powershell
git add src/services/index.js tests/promo-payout-from-programs.test.js tests/newshop_monthly_reward.test.js tests/promotion_first_month_reward.test.js
git commit -m "feat(promo): tra thuong thang sau theo chuong trinh"
```

---

### Task 6: Quà tặng thêm trên đơn

**Files:**
- Create: `src/services/immediateGift.js`
- Modify: `routes/api/sales.js` (khối `RewardEngine.applyToOrderItems` lúc tạo đơn khoảng dòng 466, và lúc sửa đơn khoảng dòng 2096)
- Test: `tests/immediate-gift.test.js`

**Interfaces:**
- Consumes: `evaluateRepeat`, `programApplies`, `listPrograms`. Dòng hàng sau `applyToOrderItems` có `productId`, `quantity`, `paidQuantity`, `deliveredQuantity`, `rewardQuantity`, `price`, `type`.
- Produces: `applyExtraGifts(items, gifts)` trả dòng đã gắn quà. Cùng `productId`: `quantity` và `paidQuantity` giữ số khách mua, `rewardQuantity` cộng số tặng, `deliveredQuantity = paidQuantity + rewardQuantity`. Khác sản phẩm: thêm một dòng `isRewardRow: true`, `price: 0`, `quantity: 0`, `paidQuantity: 0`, `deliveredQuantity` bằng số tặng. `quoteImmediateGifts(db, { customer, orderDate, items })` lọc chương trình `payTiming = immediate` và `delivery = extra`, đo `productQty` bằng `paidQuantity`, gọi `evaluateRepeat`.

- [ ] **Step 1: Write the failing test**

- 20 thùng sản phẩm 8, một chương trình G8: `paidQuantity` 20, `deliveredQuantity` 21, `rewardQuantity` 1, tiền = 20 lần giá.
- 45 thùng: giao 47, tính tiền 45.
- Đo lần hai trên kết quả đã gắn quà vẫn chỉ tặng 1 cho 20 thùng mua, không tặng cho thùng quà.
- 40 thùng rồi gọi lại `quoteImmediateGifts` với 19 thùng: quà 0, giao 19.
- Khách `promotion_enabled = 0`: không quà.
- Đơn đầu tháng sau tháng mở quán: dòng bình đã khấu trừ 30 lít quán mới (`paidQuantity` nhỏ hơn `quantity` đúng 30), không có thêm 20 lít của mốc 300, và 20 thùng hộp vẫn tặng thêm 1. Dòng bình không bị cộng thùng.
- Chương trình tặng một sản phẩm khác sản phẩm mua: thêm một dòng `isRewardRow`, `price` 0, `paidQuantity` 0, `deliveredQuantity` bằng số tặng. Dòng mua giữ nguyên số tính tiền.
- Hai chương trình tặng liền cùng khớp: quà cộng lại, không nuốt chương trình sau.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx jest tests/immediate-gift.test.js --coverage=false`

Expected: FAIL vì module chưa có.

- [ ] **Step 3: Implement and call it from the sale routes**

`routes/api/sales.js` sau mỗi lần `applyToOrderItems` gọi `quoteImmediateGifts` rồi `applyExtraGifts` trước khi ghi `sale_items`. Không thêm đường trừ kho mới: số giao và số tính tiền đi vào cột `delivered_quantity` và `paid_quantity` sẵn có. Không gỡ chặn `MONTHLY_BONUS_PROTECTED`. Đơn chỉ có quà tặng liền, còn sửa được, thì tính lại bằng cùng hai hàm.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx jest tests/immediate-gift.test.js tests/reward-deduction-engine.test.js --coverage=false`

Expected: PASS. Test khấu trừ cũ không đổi số.

- [ ] **Step 5: Commit**

```powershell
git add src/services/immediateGift.js routes/api/sales.js tests/immediate-gift.test.js
git commit -m "feat(promo): tang them thung ngay trong don"
```

---

### Task 7: Hiện quà trước khi lưu

**Files:**
- Modify: `routes/api/promotions.js` (thêm `POST /quote` trước `router.get('/:id')`)
- Modify: `public/js/sales.js` (chỗ đang vẽ thưởng tháng và quán mới, khoảng các hàm dùng `newShopGoldBuy` và `yellowReward`)
- Test: `tests/promo-quote.test.js`

**Interfaces:**
- Consumes: `quoteImmediateGifts`, `RewardEngine.resolveEntitlements`, `RewardEngine.applyToOrderItems`.
- Produces: `POST /api/promotions/quote` body `{ customerId, items: [{ productId, quantity, price, type, productName }] }`. Trả `{ items, immediateGifts, deferred }` trong đó `items` là dòng sau cả khấu trừ tháng trước và quà tặng thêm. `immediateGifts` là `{ productId, quantity }[]`.

- [ ] **Step 1: Write the failing test**

Gọi handler hoặc app test với khách thường và 20 thùng sản phẩm G8 đã seed. Kỳ vọng `immediateGifts[0].quantity === 1` và dòng đó `deliveredQuantity === 21`, `paidQuantity === 20`. Khách tháng mở quán với 300 lít bình trong quote của tháng sau không nằm ở endpoint này: quote là đơn đang mở, nên 20 thùng trong tháng mở quán vẫn có `immediateGifts` 1.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx jest tests/promo-quote.test.js --coverage=false`

Expected: FAIL với 404.

- [ ] **Step 3: Implement the route and the sale screen**

Đăng ký `/quote` trước route `/:id`. `sales.js` khi đổi số lượng gọi `/api/promotions/quote` và vẽ dòng "Tặng" bằng số `immediateGifts`, nhãn theo `type`: `box` → thùng, `keg` → vỏ, `pet` → chai. Không nhân bản công thức `floor` trong file này. Quầy và tài xế cùng file nên không thêm bản riêng cho tài xế.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx jest tests/promo-quote.test.js --coverage=false`

Expected: PASS

- [ ] **Step 5: Commit**

```powershell
git add routes/api/promotions.js public/js/sales.js tests/promo-quote.test.js
git commit -m "feat(promo): hien qua tang them truoc khi luu don"
```

---

### Task 8: Trang cấu hình

**Files:**
- Modify: `routes/api/promotions.js` (`PUT /settings` khoảng dòng 127–160, thêm `/programs` trước `/:id`)
- Modify: `views/promo-settings.html` (khối quán mới và khối thưởng tháng trong chuỗi HTML của `#promoSettingsContent`)
- Test: `tests/promo-programs-api.test.js`

**Interfaces:**
- Consumes: `listPrograms`, `createProgram`, `updateProgram`, `deleteProgram`.
- Produces:
  - `GET /api/promotions/programs`
  - `POST /api/promotions/programs`
  - `PUT /api/promotions/programs/:id`
  - `DELETE /api/promotions/programs/:id`
  - `PUT /api/promotions/settings` ghi `newShopGoldBuy` / `newShopGoldFree` vào chương trình `new_shop`, và nếu body có mốc thì ghi vào `monthly_volume`. Không gán lại `[{ threshold: 300, reward: 20 }, { threshold: 500, reward: 40 }]`.

- [ ] **Step 1: Write the failing test**

`PUT /api/promotions/programs/:id` của `monthly_volume` với hai ngưỡng 300→20 và 500→25 trả 200, và `listPrograms` thấy 25. `POST` một chương trình `repeat` mua sản phẩm A 20 tặng sản phẩm A 1, `payTiming = immediate`, `delivery = extra`, rồi `GET` thấy nó. `POST` `repeat` với hai tier trả 400. `DELETE` không xóa đơn. `PUT /settings` với `newShopGoldBuy: 8` đổi dòng mua của `new_shop` thành 8 và không đưa mốc tháng về 20/40 nếu đang là 25.

- [ ] **Step 2: Run test to verify it fails**

Run: `npx jest tests/promo-programs-api.test.js --coverage=false`

Expected: FAIL với 404.

- [ ] **Step 3: Implement the routes and replace the two locked sections**

Route `/programs` đứng trước `/:id`. Trang giữ ô ngày bắt đầu/kết thúc và nút lưu. Thay phần nhập quán mới khóa cứng và phần "Mốc thưởng (cố định)" bằng danh sách: tên, bật/tắt, lúc trả, cách giao, các dòng mua, các dòng tặng. Chương trình `keg_color` chỉ sửa hai cặp ngưỡng/quà và giữ đoạn chữ các trường hợp vàng/đen đang có trên trang. Thêm và xóa được chương trình. Nút lưu gọi API mới.

- [ ] **Step 4: Run test to verify it passes**

Run: `npx jest tests/promo-programs-api.test.js tests/promotion_calc.test.js --coverage=false`

Expected: PASS

- [ ] **Step 5: Commit**

```powershell
git add routes/api/promotions.js views/promo-settings.html tests/promo-programs-api.test.js
git commit -m "feat(promo): sua chuong trinh tren trang cau hinh"
```

---

## Self-review

- Spec mục 5.1 và loại trừ tháng mở quán: Task 1 và Task 5.
- Spec mục 5.2 bảng vàng/đen và bốn số sửa được: Task 2 và Task 5. Không tách thành hai chương trình.
- Spec mục 5.3 seed G8, tắt khi không đúng một sản phẩm: Task 3.
- Spec mục 6.1 đến 6.5: Task 1, Task 4, Task 5.
- Spec mục 6.3 và 6.6 quà tặng thêm, kho, tiền, sửa đơn: Task 6. Không có writer kho mới.
- Spec mục 7 trang cấu hình và nhãn đơn vị: Task 7 và Task 8.
- Đơn cũ không tính lại: Task 3 không đụng `sales`, Task 5 không ghi lại `reward_history` đã có.
