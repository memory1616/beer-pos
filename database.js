const Database = require('better-sqlite3');
const { PAID_QUANTITY_SQL } = require('./src/services/rewardDeduction');
const path = require('path');
const fs = require('fs');

const logger = console;

// Cho phép trỏ sang DB khác qua env DB_PATH (dùng cho test/script kiểm thử
// trên bản sao, tránh ghi nhầm vào DB thật).
const dbPath = process.env.DB_PATH
    ? path.resolve(process.env.DB_PATH)
  : path.join(__dirname, 'database.sqlite');

// ─────────────────────────────────────────────────────────────────────────────
// ĐÓNG KẾT NỐI CŨ KHI ĐƯỢC REQUIRE LẠI
// ─────────────────────────────────────────────────────────────────────────────
// Jest reset module registry giữa mỗi test file → `database.js` được `require`
// lại → tạo handle `better-sqlite3` MỚI, nhưng handle native CŨ vẫn mở (JS GC
// không đóng file descriptor của better-sqlite3).
//
// Hậu quả: mỗi test file giữ 1 handle tới 1 file DB riêng → sau 83 test file
// là 83 handle. Trên Windows, file đang bị handle giữ → KHÔNG xoá được →
// mỗi lần chạy test tích tụ ~11 MB × số test file vào thư mục tạm → nhanh
// chóng đầy ổ đĩa (`ENOSPC`) → test fail-closed dừng cả suite.
//
// Giải pháp: giữ registry handle trên module builtin `fs` — là singleton
// thật của Node, DÙNG CHUNG giữa mọi vm context của Jest.
//
// (Không dùng `globalThis` hay `process`: Jest tạo context mới cho mỗi test
// file → mỗi lần require lại `database.js` sẽ thấy registry RỖNG → handle cũ
// không bao giờ được đóng. Đã kiểm chứng bằng probe test.)
//
// Chỉ áp dụng khi `DB_PATH` được set (tức là trong test/script) — ở production
// `database.js` chỉ được require 1 lần nên không có thay đổi hành vi.
const REG_KEY = '__beerOpenDbHandles';

if (process.env.DB_PATH) {
  const prev = fs[REG_KEY];
  if (Array.isArray(prev)) {
    for (const h of prev) {
      try {
        if (h && typeof h.close === 'function' && h.open) h.close();
      } catch (_) {
        /* handle đã đóng hoặc lỗi — bỏ qua */
      }
      // Xoá file DB của handle vừa đóng (nếu chưa bị xoá).
      try {
        if (h && h.__beerDbPath) {
          fs.rmSync(h.__beerDbPath, { force: true });
          fs.rmSync(h.__beerDbPath + '-wal', { force: true });
          fs.rmSync(h.__beerDbPath + '-shm', { force: true });
        }
      } catch (_) {
        /* file đang bị khoá hoặc đã xoá — không sao */
      }
    }
  }
  fs[REG_KEY] = [];
}

const db = new Database(dbPath);

if (process.env.DB_PATH) {
  // Đăng ký handle này để lần require sau có thể đóng.
  if (!Array.isArray(fs[REG_KEY])) fs[REG_KEY] = [];
  db.__beerDbPath = dbPath;
  fs[REG_KEY].push(db);

  // Worker Jest kết thúc → đóng handle + xoá file DB test.
  // `process.on('exit')` chạy SAU CÙNG (sau mọi test + cleanup) → an toàn.
  //
  // Lưu ý: Jest dùng `process.exit()` để kết thúc worker → hook `exit` KHÔNG
  // chạy. Vì vậy đăng ký THÊM hook `beforeExit` (fires khi event loop rỗng)
  // và hook `SIGINT`/`SIGTERM` (khi worker bị kill).
  if (!fs.__beerDbExitHookInstalled) {
    fs.__beerDbExitHookInstalled = true;

    const cleanupHandles = () => {
      const handles = fs[REG_KEY];
      if (!Array.isArray(handles)) return;
      for (const h of handles) {
        try {
          if (h && typeof h.close === 'function' && h.open) h.close();
        } catch (_) {
          /* ignore */
        }
        try {
          if (h && h.__beerDbPath) {
            fs.rmSync(h.__beerDbPath, { force: true });
            fs.rmSync(h.__beerDbPath + '-wal', { force: true });
            fs.rmSync(h.__beerDbPath + '-shm', { force: true });
          }
        } catch (_) {
          /* ignore */
        }
      }
      fs[REG_KEY] = [];
    };

    // Ghi registry ra biến module-level của `fs` để `globalTeardown` (process
    // cha) cũng có thể gọi cleanup nếu cần.
    fs.__beerDbCleanup = cleanupHandles;

    process.on('exit', cleanupHandles);
    process.on('beforeExit', cleanupHandles);
    for (const sig of ['SIGINT', 'SIGTERM', 'SIGHUP']) {
      process.on(sig, () => {
        cleanupHandles();
        process.exit(0);
      });
    }
  }
}

if (process.env.DB_PATH) {
  logger.log(`[DB] Using custom database path: ${dbPath}`);
}

// ═══════════════════════════════════════════════════════════════════════════
// GUARD CHỐNG GHI NHẦM LÊN DB VẬN HÀNH
// ═══════════════════════════════════════════════════════════════════════════
// `src/utils/dbWriteGuard.js` cảnh báo khi mở DB vận hành mà KHÔNG có DB_PATH.
// Đây là trường hợp nguy hiểm nhất: script/migration chạy ngoài ý muốn sẽ
// GHI vào dữ liệu vận hành (đơn giả, công nợ, vỏ bình, khuyến mãi...).
// Ở production, app vẫn phải chạy với DB thật → KHÔNG chặn.
try {
  const guard = require('./src/utils/dbWriteGuard');
  guard.assertDatabaseWritable(dbPath);
} catch (_) {
  // Guard là lớp phòng thủ — không được làm app fail vì lỗi guard.
}

// Run database migrations
try {
  const { runMigrations, runBusinessFeaturesMigration } = require('./database/migration');
  const migrationResult = runMigrations(db);
  if (migrationResult.success && !migrationResult.skipped) {
    logger.log('[MIGRATION] Database migrations completed successfully');
  }

  // Run business features migration
  const bizResult = runBusinessFeaturesMigration(db);
  if (bizResult.success && !bizResult.skipped) {
    logger.log('[MIGRATION] Business features migration completed');
  }

  // Run driver portal migration (idempotent, chạy độc lập version gate)
  const { runDriverPortalMigration, runDriverStaffMigration, runDriverKegReceiptMigration, runDriverWorkDaysMigration, runDriverSalaryAdvanceMigration, runMissingBusinessTablesMigration, runDailyReportNotifyMigration, runAuditLogMigration, runDriverPushMigration, runZaloOauthMigration, runDebtManagementMigration, runDebtSaleCreditFlagMigration, runBusinessDayCutoffMigration, runAuditLogUnificationMigration, runDriverAttendanceMigration, runBusinessRegionsMigration, runSaleDispatchStatusMigration, runSaleRegionDispatchBackfillMigration, runSepayDebtSettlementMigration, runDebtZaloNotifyMigration, runSepayAutoPollMigration, runCustomerClosureMigration, runCustomerClosureDevicesMigration, runSalePreorderMigration, runSepaySmartMatchingMigration, runDeliveryReconciliationLockMigration, runDebtNotificationJobsMigration, runDriverCashCollectionsMigration, runDropDuplicateIndexesMigration, runPurgeOrphanNotificationJobsMigration, runBackfillRewardDeductionMigration, runPhase2kNotificationJobColumnsMigration, runAddMappingIdToCustomerGroupsMigration, runBackfillPhase2kNotificationJobEventDataMigration, runStaffBankPayoutMigration, runKegReconciliationMigration, runKegReconciliationHardeningMigration, runKegLossNotificationMigration } = require('./database/migration');
  const driverResult = runDriverPortalMigration(db);
  if (driverResult.success) {
    logger.log('[MIGRATION] Driver portal schema ready');
  }

  // Run driver staff & salary migration (bảng lương tài xế)
  const driverStaffResult = runDriverStaffMigration(db);
  if (driverStaffResult.success) {
    logger.log('[MIGRATION] Driver staff salary schema ready');
  }

  // Run driver keg receipt migration (bảng phiếu thu vỏ)
  const kegReceiptResult = runDriverKegReceiptMigration(db);
  if (kegReceiptResult.success) {
    logger.log('[MIGRATION] Driver keg receipt schema ready');
  }

  // Run driver work-days migration (tính lương theo ngày làm)
  const workDaysResult = runDriverWorkDaysMigration(db);
  if (workDaysResult.success) {
    logger.log('[MIGRATION] Driver salary work-days schema ready');
  }

  // Run driver salary advance migration (ứng lương tài xế)
  const advanceResult = runDriverSalaryAdvanceMigration(db);
  if (advanceResult.success) {
    logger.log('[MIGRATION] Driver salary advance schema ready');
  }

  // Run missing business tables migration (bảng nghiệp vụ bị thiếu do 004 bị skip)
  const missingTablesResult = runMissingBusinessTablesMigration(db);
  if (missingTablesResult.success) {
    logger.log('[MIGRATION] Missing business tables schema ready');
  }

  // Run daily report notify migration (lịch sử gửi báo cáo tự động qua Zalo/Telegram)
  const reportNotifyResult = runDailyReportNotifyMigration(db);
  if (reportNotifyResult.success) {
    logger.log('[MIGRATION] Daily report notify schema ready');
  }

  // Run audit log migration (nhật ký thao tác — ai làm gì)
  const auditLogResult = runAuditLogMigration(db);
  if (auditLogResult.success) {
    logger.log('[MIGRATION] Audit log schema ready');
  }

  // Run driver push notification migration (Web Push cho tài xế)
  const pushResult = runDriverPushMigration(db);
  if (pushResult.success) {
    logger.log('[MIGRATION] Driver push notification schema ready');
  }

  // Run Zalo OA OAuth v4 migration (seed setting refresh_token / app_id / secret_key)
  const zaloOauthResult = runZaloOauthMigration(db);
  if (zaloOauthResult.success) {
    logger.log('[MIGRATION] Zalo OA OAuth settings ready');
  }

  // Run Debt Management migration (sổ công nợ Gia Huy — 7 bảng `debt_*`)
  const debtResult = runDebtManagementMigration(db);
  if (debtResult.success) {
    logger.log('[MIGRATION] Debt management schema ready');
  }

  // Run Debt credit-flag migration (cột `sales.is_credit` — đánh dấu đơn bán chịu)
  const debtFlagResult = runDebtSaleCreditFlagMigration(db);
  if (debtFlagResult.success) {
    logger.log('[MIGRATION] Debt sale credit flag ready');
  }

  // Run Business day cutoff migration (ngày nghiệp vụ — cutoff 19:00)
  const businessDayResult = runBusinessDayCutoffMigration(db);
  if (businessDayResult.success) {
    logger.log('[MIGRATION] Business day cutoff ready');
  }

  // Run Audit log unification migration (056) — actor cho log kho/vỏ,
  // index composite, drop bảng chết `action_logs`, seed retention.
  const auditUnifyResult = runAuditLogUnificationMigration(db);
  if (auditUnifyResult.success) {
    logger.log('[MIGRATION] Audit log unification ready');
  }

  // Run driver attendance migration (057) — bảng chấm công tài xế
  const attendanceResult = runDriverAttendanceMigration(db);
  if (attendanceResult.success) {
    logger.log('[MIGRATION] Driver attendance schema ready');
  }

  // Run business regions migration (058) — khu vực kinh doanh + phân công tài xế
  const regionsResult = runBusinessRegionsMigration(db);
  if (regionsResult.success) {
    logger.log('[MIGRATION] Business regions schema ready');
  }

  // Run sale dispatch status migration (059) — cờ đơn chờ điều phố
  const dispatchStatusResult = runSaleDispatchStatusMigration(db);
  if (dispatchStatusResult.success) {
    logger.log('[MIGRATION] Sale dispatch status schema ready');
  }

  // Run sale region dispatch backfill migration (060) — vá snapshot khu vực
  // + trạng thái điều phố cho đơn trong kỷ nguyên điều phố
  const backfillResult = runSaleRegionDispatchBackfillMigration(db);
  if (backfillResult.success) {
    logger.log('[MIGRATION] Sale region dispatch backfill ready');
  }

  // Run Sepay migration (061) — gạch nợ công nợ tự động từ giao dịch Sepay
  const sepayResult = runSepayDebtSettlementMigration(db);
  if (sepayResult.success) {
    logger.log('[MIGRATION] Sepay debt settlement schema ready');
  }

  // Run debt Zalo notify migration (062) — schema thông báo công nợ Zalo
  const debtNotifyResult = runDebtZaloNotifyMigration(db);
  if (debtNotifyResult.success) {
    logger.log('[MIGRATION] Debt Zalo notify schema ready');
  }

  // Run Sepay auto-poll migration (063) — tự động đối soát định kỳ
  const sepayAutoPollResult = runSepayAutoPollMigration(db);
  if (sepayAutoPollResult.success) {
    logger.log('[MIGRATION] Sepay auto-poll schema ready');
  }

  // Run customer closure migration (064) — phiếu chốt khách ngừng bán
  const customerClosureResult = runCustomerClosureMigration(db);
  if (customerClosureResult.success) {
    logger.log('[MIGRATION] Customer closure schema ready');
  }

  // Run customer closure devices migration (065) — thu hồi thiết bị khi chốt khách
  const customerClosureDevicesResult = runCustomerClosureDevicesMigration(db);
  if (customerClosureDevicesResult.success) {
    logger.log('[MIGRATION] Customer closure devices schema ready');
  }

  // Run sale preorder migration (066) — đặt hàng trước (đẩy lúc 07:00 ngày giao)
  const salePreorderResult = runSalePreorderMigration(db);
  if (salePreorderResult.success) {
    logger.log('[MIGRATION] Sale preorder schema ready');
  }

  // Run Sepay smart matching migration (067) — gạch nợ thông minh
  // (nhận diện khách theo số tài khoản người gửi, không cần mã QR)
  const sepaySmartResult = runSepaySmartMatchingMigration(db);
  if (sepaySmartResult.success) {
    logger.log('[MIGRATION] Sepay smart matching schema ready');
  }

  // Run delivery reconciliation lock migration (068)
  // - Đối soát mỗi phiếu giao chỉ 1 lần (`reconciled_at`)
  // - Khoá số liệu đã xác nhận (`confirmed_by`) → chỉ quản lý mới sửa được
  const deliveryReconLockResult = runDeliveryReconciliationLockMigration(db);
  if (deliveryReconLockResult.success) {
    logger.log('[MIGRATION] Delivery reconciliation lock schema ready');
  }

  // Run debt notification jobs migration (069)
  // - Hàng đợi bền vững `debt_notification_jobs` (durable queue / outbox)
  // - Ràng buộc 1 khách ↔ 1 nhóm Zalo (unique index nếu dữ liệu không trùng)
  const debtNotifyJobsResult = runDebtNotificationJobsMigration(db);
  if (debtNotifyJobsResult.success) {
    logger.log('[MIGRATION] Debt notification jobs schema ready');
  }

  // Run driver cash collections migration (070)
  // - Thu tiền mặt của tài xế tại điểm giao (`driver_cash_collections`)
  // - Phiếu bàn giao tiền mặt cuối ngày (`driver_cash_handovers`)
  const driverCashResult = runDriverCashCollectionsMigration(db);
  if (driverCashResult.success) {
    logger.log('[MIGRATION] Driver cash collections schema ready');
  }

  // Run drop duplicate indexes migration (071)
  // - Dọn index trùng cột (14 nhóm) phát hiện trong audit repo
  // - Chỉ DROP index phụ trợ, KHÔNG đụng dữ liệu
  const dropDupIndexResult = runDropDuplicateIndexesMigration(db);
  if (dropDupIndexResult.success) {
    logger.log('[MIGRATION] Duplicate indexes cleaned');
  }

  // Run purge orphan notification jobs migration (072)
  // - Dọn job thông báo mồ côi (khách đã bị xoá cứng)
  // - Tránh nghẽn hàng đợi lease (job mồ côi chiếm LIMIT → job hợp lệ bị trì hoãn)
  const purgeOrphanJobsResult = runPurgeOrphanNotificationJobsMigration(db);
  if (purgeOrphanJobsResult.success) {
    logger.log('[MIGRATION] Orphan notification jobs cleaned');
  }

  // Run backfill reward deduction columns migration (073)
  // - Mô hình mới: paid_quantity (tính tiền) + reward_quantity (thưởng giao)
  // - Backfill tương thích cho dữ liệu cũ, KHÔNG đổi số liệu lịch sử
  const rewardDeductionResult = runBackfillRewardDeductionMigration(db);
  if (rewardDeductionResult.success) {
    logger.log('[MIGRATION] Reward deduction columns backfilled');
  }

  // Run Phase 2K notification job event columns migration (074)
  // - Provider `beer_zalo_hub` đẩy SỰ KIỆN công nợ sang BeerZaloHub
  // - Thêm cột nullable trên `debt_notification_jobs` (KHÔNG sửa dữ liệu cũ)
  const phase2kJobColumnsResult = runPhase2kNotificationJobColumnsMigration(db);
  if (phase2kJobColumnsResult.success) {
    logger.log('[MIGRATION] Phase 2K notification job event columns ready');
  }

  // Run `mapping_id` on `debt_customer_groups` migration (075)
  // - BeerPOS giữ mirror của mapping ở BeerZaloHub; cần `mapping_id` để
  //   GỠ đúng mapping (không tắt nhầm mapping của khách khác)
  // - ADDITIVE — chỉ thêm cột nullable trên `debt_customer_groups`
  const mappingIdResult = runAddMappingIdToCustomerGroupsMigration(db);
  if (mappingIdResult.success) {
    logger.log('[MIGRATION] debt_customer_groups.mapping_id ready');
  }

  // Run backfill dữ liệu sự kiện Phase 2K cho job cũ (076)
  // - Job cũ ghi vào DB mà không có `transaction_type` / `phase2k_event_type` /
  //   `payment_method` → worker dựng event thất bại với lỗi VĨNH VIỄN →
  //   thông báo không bao giờ tới khách.
  // - Điền lại từ `debt_transactions` (nguồn sự thật), KHÔNG đoán.
  const phase2kBackfillResult = runBackfillPhase2kNotificationJobEventDataMigration(db);
  if (phase2kBackfillResult.success) {
    logger.log('[MIGRATION] Phase 2K notification job event data backfilled');
  }

  // Run staff bank payout migration (077)
  // - Thêm bank_code / bank_account / bank_account_name cho sales_staff + driver_staff
  //   để dựng QR chuyển lương (VietQR).
  // - ADDITIVE — chỉ thêm cột nullable.
  const staffBankResult = runStaffBankPayoutMigration(db);
  if (staffBankResult.success) {
    logger.log('[MIGRATION] staff bank payout columns ready');
  }

  // Run purchase_items index migration (078)
  // - purchase_items được JOIN theo purchase_id/product_id ở nhiều route.
  // - ADDITIVE — chỉ thêm index.
  try {
    const purchaseItemsIdx = require('./database/migrations/078_purchase_items_indexes');
    purchaseItemsIdx.up(db);
    logger.log('[MIGRATION] purchase_items indexes ready');
  } catch (e) {
    logger.error('[MIGRATION] purchase_items indexes error:', e.message);
  }

  // Run keg reconciliation migration (079) — kiểm đếm vỏ tại khách khi giao
  // - Bảng `keg_reconciliations` (1 phiếu/hóa đơn đối soát 1 lần, bất biến)
  // - LOST = N - R - T; KHÔNG cộng dồn lũy kế; chống double-submit bằng token
  const kegReconResult = runKegReconciliationMigration(db);
  if (kegReconResult.success) {
    logger.log('[MIGRATION] Keg reconciliation schema ready');
  }

  // Run keg reconciliation hardening (080) — FK + trigger bất biến + index
  // - Bản ghi đối soát vỏ không bị xoá / ghi đè số liệu gốc ở mức DB
  const kegReconHardening = runKegReconciliationHardeningMigration(db);
  if (kegReconHardening.success) {
    logger.log('[MIGRATION] Keg reconciliation hardening ready');
  }

  // Run keg loss notification (081) — cột số liệu vỏ trên hàng đợi thông báo
  // - Adapter dựng được sự kiện KEG_LOST từ job
  // - Setting `keg_lost_notify_enabled` (rollback = '0')
  const kegLossNotify = runKegLossNotificationMigration(db);
  if (kegLossNotify.success) {
    logger.log('[MIGRATION] Keg loss notification ready');
  }
} catch (error) {
  logger.error('[MIGRATION] Migration error:', error.message);
}

// 082 đứng ngoài try phía trên: chuỗi migration cũ dừng khi thiếu auth_sessions,
// nhưng bảng chương trình vẫn phải có trên DB mới.
try {
  const { runPromoProgramsMigration } = require('./database/migration');
  const promoPrograms = runPromoProgramsMigration(db);
  if (promoPrograms.success) {
    logger.log('[MIGRATION] Promo programs ready');
  }
} catch (error) {
  logger.error('[MIGRATION] Promo programs error:', error.message);
}

// 083 — cột tham chiếu hóa đơn trên giao dịch Sepay. Chạy riêng để không bị
// ảnh hưởng bởi các try/catch migration cũ ở trên.
try {
  const { runSepayInvoiceReferenceMigration } = require('./database/migration');
  const sepayInvoice = runSepayInvoiceReferenceMigration(db);
  if (sepayInvoice.success) {
    logger.log('[MIGRATION] Sepay invoice reference ready');
  }
} catch (error) {
  logger.error('[MIGRATION] Sepay invoice reference error:', error.message);
}

// 084 — khách tiềm năng từ landing + nhật ký cảnh báo vận hành (bảng mới).
try {
  const { runLandingLeadsOpsAlertsMigration } = require('./database/migration');
  const leadsOps = runLandingLeadsOpsAlertsMigration(db);
  if (leadsOps.success) {
    logger.log('[MIGRATION] Landing leads + ops alerts ready');
  }
} catch (error) {
  logger.error('[MIGRATION] Landing leads + ops alerts error:', error.message);
}

// 085 — cột liên kết bút toán chi phí nhân công với bản ghi lương (ref_*).
// Chạy riêng ngoài các try cũ; helper salaryExpense cũng tự bổ sung cột
// khi cần (phòng DB mới chưa có bảng expenses lúc chạy migration).
try {
  const { runSalaryExpenseRefMigration } = require('./database/migration');
  const salaryExpenseRef = runSalaryExpenseRefMigration(db);
  if (salaryExpenseRef.success) {
    logger.log('[MIGRATION] Salary expense ref ready');
  }
} catch (error) {
  logger.error('[MIGRATION] Salary expense ref error:', error.message);
}

// 086 — nhắc khuyến mãi cuối tháng: cột promo_* trên hàng đợi + settings mặc định tắt.
try {
  const { runPromoReminderNotificationMigration } = require('./database/migration');
  const promoReminder = runPromoReminderNotificationMigration(db);
  if (promoReminder.success) {
    logger.log('[MIGRATION] Promo reminder notification ready');
  }
} catch (error) {
  logger.error('[MIGRATION] Promo reminder migration error:', error.message);
}

// 087 — gỡ kênh cũ: chuyển cấu hình provider/channel cũ sang BeerZaloHub, xoá setting thừa.
try {
  const { runRemoveOmnicallChainMigration } = require('./database/migration');
  const omnicallRemove = runRemoveOmnicallChainMigration(db);
  if (omnicallRemove.success) {
    logger.log('[MIGRATION] Remove old notify chain ready');
  }
} catch (error) {
  logger.error('[MIGRATION] Remove old notify chain error:', error.message);
}

// 088 — gỡ BeerPOS Zalo Gateway: chuyển cấu hình gateway cũ sang BeerZaloHub, xoá setting thừa.
try {
  const { runRemoveGatewayMigration } = require('./database/migration');
  const gatewayRemove = runRemoveGatewayMigration(db);
  if (gatewayRemove.success) {
    logger.log('[MIGRATION] Remove Zalo gateway ready');
  }
} catch (error) {
  logger.error('[MIGRATION] Remove Zalo gateway error:', error.message);
}

// Helper: get current Vietnam date string (YYYY-MM-DD) in Asia/Ho_Chi_Minh timezone
function getVietnamDateStr() {
  const now = new Date();
  const vn = new Date(now.getTime() + 7 * 60 * 60 * 1000);
  return vn.getUTCFullYear() + '-' +
    String(vn.getUTCMonth() + 1).padStart(2, '0') + '-' +
    String(vn.getUTCDate()).padStart(2, '0');
}

// Helper: get current Vietnam time string (HH:MM:SS) in Asia/Ho_Chi_Minh timezone
function getVietnamTimeStr() {
  const now = new Date();
  const vn = new Date(now.getTime() + 7 * 60 * 60 * 1000);
  return String(vn.getUTCHours()).padStart(2, '0') + ':' +
    String(vn.getUTCMinutes()).padStart(2, '0') + ':' +
    String(vn.getUTCSeconds()).padStart(2, '0');
}

// ═══════════════════════════════════════════════════════════════════════════
// NGÀY NGHIỆP VỤ (BUSINESS DAY) — ĐÃ BỎ CUTOFF (từ 2026-11-18)
// ═══════════════════════════════════════════════════════════════════════════
// Lịch sử: trước đây có quy tắc "đơn tạo sau 19:00 hằng ngày được tính là
// đơn của ngày mai" (giờ chốt lấy từ setting `business_day_cutoff_hour`,
// mặc định 19). Quy tắc này đã bị BỎ hoàn toàn theo yêu cầu nghiệp vụ.
//
// Hiện tại:
//  - `getVietnamDateStr()`  → ngày LỊCH THỰC (giờ VN) — nguồn duy nhất.
//  - `getBusinessDateStr()` → TRÙNG với ngày lịch thực (không còn lệch).
//
// Setting `business_day_cutoff_hour` vẫn còn trong DB để TƯƠNG THÍCH NGƯỢC
// (rollback an toàn), nhưng KHÔNG còn được đọc để tính ngày.
//
// ⚠️ `sales.date` của các đơn ĐÃ tạo trước khi bỏ cutoff vẫn giữ nguyên
//    giá trị ngày nghiệp vụ cũ (có thể là ngày hôm sau). Không sửa dữ liệu
//    lịch sử để tránh sai lệch các báo cáo đã đối soát.

/**
 * Giờ chốt ngày nghiệp vụ — ĐÃ BỎ (từ 2026-11-18), luôn trả 0.
 *
 * Ngày nghiệp vụ luôn bằng ngày LỊCH THỰC (giờ VN).
 * Setting `business_day_cutoff_hour` vẫn còn trong DB (tương thích ngược)
 * nhưng KHÔNG còn được đọc.
 *
 * @returns {number} 0
 */
function getBusinessCutoffHour() {
  return 0;
}

/**
 * Ngày nghiệp vụ hiện tại (YYYY-MM-DD, giờ VN).
 *
 * KHÔNG còn áp dụng quy tắc chốt 19:00 → luôn trả về ngày LỊCH THỰC.
 *
 * @param {Date} [now] - mốc thời gian (mặc định = hiện tại). Dùng cho test.
 * @returns {string} YYYY-MM-DD
 */
function getBusinessDateStr(now = new Date()) {
  const vn = new Date(now.getTime() + 7 * 60 * 60 * 1000);
  return vn.getUTCFullYear() + '-' +
    String(vn.getUTCMonth() + 1).padStart(2, '0') + '-' +
    String(vn.getUTCDate()).padStart(2, '0');
}

/**
 * Ngày nghiệp vụ của 1 mốc thời gian bất kỳ (dùng để ghi bút toán cũ,
 * backfill, đối soát).
 *
 * @param {Date|string|number} at
 * @returns {string} YYYY-MM-DD
 */
function getBusinessDateFor(at = new Date()) {
  const d = at instanceof Date ? at : new Date(at);
  if (Number.isNaN(d.getTime())) return getBusinessDateStr();
  return getBusinessDateStr(d);
}

// Export for use in other modules
module.exports = { db, getVietnamDateStr, getVietnamTimeStr, getBusinessDateStr, getBusinessDateFor, getBusinessCutoffHour };

// Enable foreign keys
db.pragma('foreign_keys = ON');

// Tổng bình keg trong kho: chỉ cộng tồn dương (hiển thị ô Kho — vỏ đang nắm giữ thực tế)
db.SQL_KEG_WAREHOUSE_POSITIVE_STOCK =
  "SELECT COALESCE(SUM(CASE WHEN stock > 0 THEN stock ELSE 0 END), 0) as total FROM products WHERE type = 'keg'";
// Tổng đại số SUM(stock) keg — có âm; dùng cho TỔNG VỎ BÌNH = raw + khách + rỗng
db.SQL_KEG_WAREHOUSE_RAW_STOCK =
  "SELECT COALESCE(SUM(stock), 0) as total FROM products WHERE type = 'keg'";

// ========== MIGRATION: Merge keg_log + keg_transactions → keg_transactions_log ==========
// Run before creating tables so CREATE TABLE IF NOT EXISTS is safe
try {
  const logCount = db.prepare('SELECT COUNT(*) as c FROM keg_log').get();
  const txCount  = db.prepare('SELECT COUNT(*) as c FROM keg_transactions').get();

  if ((logCount?.c || 0) > 0) {
    db.prepare(`
      INSERT INTO keg_transactions_log
        (type, quantity, exchanged, purchased, customer_id, customer_name,
         inventory_after, empty_after, holding_after, note, date)
      SELECT
        'adjust' as type,
        COALESCE(change, 0) as quantity,
        0, 0,
        customer_id, NULL,
        0, 0, 0,
        COALESCE(note, '') as note,
        COALESCE(date, CURRENT_TIMESTAMP) as date
      FROM keg_log
    `).run();
    logger.log('Migrated', logCount.c, 'rows from keg_log → keg_transactions_log');
  }

  if ((txCount?.c || 0) > 0) {
    db.prepare(`
      INSERT INTO keg_transactions_log
        (type, quantity, exchanged, purchased, customer_id, customer_name,
         inventory_after, empty_after, holding_after, note, date)
      SELECT
        CASE type
          WHEN 'delivery' THEN 'deliver'
          WHEN 'return'  THEN 'collect'
          ELSE type
        END as type,
        quantity,
        0, 0,
        customer_id, NULL,
        0, 0, 0,
        COALESCE(note, '') as note,
        COALESCE(date, CURRENT_TIMESTAMP) as date
      FROM keg_transactions
    `).run();
    logger.log('Migrated', txCount.c, 'rows from keg_transactions → keg_transactions_log');
  }

  // Safe to drop old tables (data already migrated)
  db.exec('DROP TABLE IF EXISTS keg_log');
  db.exec('DROP TABLE IF EXISTS keg_transactions');
  logger.log('Dropped legacy keg tables (keg_log, keg_transactions)');
} catch (e) {
  logger.log('Keg migration note:', e.message);
}

// ========== PERFORMANCE PRAGMAS ==========
db.pragma('journal_mode = WAL');
db.pragma('synchronous = NORMAL');
db.pragma('cache_size = -64000');
db.pragma('temp_store = MEMORY');
db.pragma('legacy_file_format = OFF');

// busy_timeout: khi 2 tiến trình ghi đồng thời (PM2 + node-cron '* * * * *'
// + script ops chạy nền), SQLite mặc định ném SQLITE_BUSY NGAY thay vì chờ.
// 5000ms = chờ tối đa 5s rồi mới lỗi → giảm rủi ro "database is locked"
// khi cron chạy trùng với request của tài xế. (better-sqlite3 mặc định đã đặt
// 5000 cho connection mới, nhưng đặt tường minh để không phụ thuộc mặc định.)
db.pragma('busy_timeout = 5000');

// ========== KEG TRANSACTIONS LOG — single table for all keg movements ==========
// Create FIRST so migration (below) can use it on existing DB
db.exec(`
  CREATE TABLE IF NOT EXISTS keg_transactions_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    type TEXT NOT NULL CHECK(type IN ('deliver','collect','import','adjust','sell_empty','gift','lost','replacement','sale_delete')),
    quantity INTEGER NOT NULL,
    exchanged INTEGER DEFAULT 0,
    purchased INTEGER DEFAULT 0,
    customer_id INTEGER,
    customer_name TEXT,
    inventory_after INTEGER NOT NULL,
    empty_after INTEGER NOT NULL,
    holding_after INTEGER NOT NULL,
    lost_after INTEGER DEFAULT 0,
    note TEXT,
    date TEXT DEFAULT CURRENT_TIMESTAMP
  )
`);
try { db.exec(`CREATE INDEX IF NOT EXISTS idx_keg_tx_log_date ON keg_transactions_log(date)`); } catch (_) {}
try { db.exec(`CREATE INDEX IF NOT EXISTS idx_keg_tx_log_type ON keg_transactions_log(type)`); } catch (_) {}
try { db.exec(`CREATE INDEX IF NOT EXISTS idx_keg_tx_log_customer ON keg_transactions_log(customer_id)`); } catch (_) {}
// Migration: Add lost_after column if not exists
try { db.exec(`ALTER TABLE keg_transactions_log ADD COLUMN lost_after INTEGER DEFAULT 0`); } catch (_) {}

// CHECK đã đủ loại thì không dựng lại bảng (tránh SELECT * lệch cột và để lại bảng rỗng).
require('./database/kegTxLogConstraint').ensureKegTxLogConstraint(db, logger);

// Create tables
db.exec(`
  -- Customers table
  CREATE TABLE IF NOT EXISTS customers (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    phone TEXT,
    deposit REAL DEFAULT 0,
    keg_balance INTEGER DEFAULT 0,
    archived INTEGER DEFAULT 0,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
  );

  -- Products table
  CREATE TABLE IF NOT EXISTS products (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    slug TEXT UNIQUE,
    name TEXT NOT NULL,
    stock INTEGER DEFAULT 0,
    damaged_stock INTEGER DEFAULT 0,
    cost_price REAL DEFAULT 0,
    sell_price REAL DEFAULT 0,
    type TEXT DEFAULT 'keg', -- 'keg' = bình 1L, 'pet' = chai nhựa, 'box' = hộp 23L
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
  );

  -- Prices table (custom prices per customer-product)
  -- Note: Changed to NO ACTION to preserve prices when products are soft-deleted
  CREATE TABLE IF NOT EXISTS prices (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    customer_id INTEGER NOT NULL,
    product_id INTEGER NOT NULL,
    price REAL NOT NULL,
    FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE,
    FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE NO ACTION,
    UNIQUE(customer_id, product_id)
  );

  -- Sales table
  CREATE TABLE IF NOT EXISTS sales (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    customer_id INTEGER,
    date TEXT DEFAULT CURRENT_TIMESTAMP,
    total REAL NOT NULL,
    profit REAL DEFAULT 0,
    deliver_kegs INTEGER DEFAULT 0,
    return_kegs INTEGER DEFAULT 0,
    keg_balance_after INTEGER DEFAULT 0,
    type TEXT DEFAULT 'sale',
    note TEXT,
    status TEXT DEFAULT 'completed',
    archived INTEGER DEFAULT 0,
    FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE SET NULL
  );

  -- Index for customer sales queries (tối ưu theo dõi lịch sử khách hàng)
  CREATE INDEX IF NOT EXISTS idx_sales_customer_date ON sales(customer_id, date);

  -- Sale items table
  -- Note: Changed to NO ACTION to preserve sale_items when products are soft-deleted
  CREATE TABLE IF NOT EXISTS sale_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sale_id INTEGER NOT NULL,
    product_id INTEGER NOT NULL,
    quantity INTEGER NOT NULL,
    price REAL NOT NULL,
    cost_price REAL DEFAULT 0,
    profit REAL DEFAULT 0,
    product_slug TEXT,
    FOREIGN KEY (sale_id) REFERENCES sales(id) ON DELETE CASCADE,
    FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE NO ACTION
  );

  -- Damaged products table (theo dõi bia lỗi/hư)
  -- Note: Changed to NO ACTION to preserve records when products are soft-deleted
  CREATE TABLE IF NOT EXISTS damaged_products (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id INTEGER NOT NULL,
    quantity INTEGER NOT NULL,
    reason TEXT,
    date TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE NO ACTION
  );

  -- Purchases/Imports table (theo dõi nhập hàng)
  CREATE TABLE IF NOT EXISTS purchases (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    date TEXT DEFAULT CURRENT_TIMESTAMP,
    total_amount REAL NOT NULL,
    note TEXT,
    archived INTEGER DEFAULT 0
  );

  -- Purchase items table
  -- Note: Changed to NO ACTION to preserve records when products are soft-deleted
  CREATE TABLE IF NOT EXISTS purchase_items (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    purchase_id INTEGER NOT NULL,
    product_id INTEGER NOT NULL,
    quantity INTEGER NOT NULL,
    unit_price REAL NOT NULL,
    total_price REAL NOT NULL,
    FOREIGN KEY (purchase_id) REFERENCES purchases(id) ON DELETE CASCADE,
    FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE NO ACTION
  );
`);

// Migration: Add cost_price column if it doesn't exist
try {
  db.exec(`ALTER TABLE products ADD COLUMN cost_price REAL DEFAULT 0`);
} catch (e) {
  // Column already exists, ignore
}

try {
  db.exec(`ALTER TABLE sales ADD COLUMN profit REAL DEFAULT 0`);
} catch (e) {
  // Column already exists, ignore
}

try {
  db.exec(`ALTER TABLE sales ADD COLUMN deliver_kegs INTEGER DEFAULT 0`);
} catch (e) {
  // Column already exists, ignore
}

try {
  db.exec(`ALTER TABLE sales ADD COLUMN return_kegs INTEGER DEFAULT 0`);
} catch (e) {
  // Column already exists, ignore
}

try {
  db.exec(`ALTER TABLE sales ADD COLUMN keg_balance_after INTEGER DEFAULT 0`);
} catch (e) {
  // Column already exists, ignore
}

try {
  db.exec(`ALTER TABLE sales ADD COLUMN date TEXT DEFAULT CURRENT_TIMESTAMP`);
} catch (e) {
  // Column already exists, ignore
}

// Migration: Add payment_status column to sales
try {
  db.exec(`ALTER TABLE sales ADD COLUMN payment_status TEXT DEFAULT 'unpaid'`);
} catch (e) {
  // Column already exists, ignore
}

// Backwards-compat view: if legacy DB has no date column, populate it from created_at
// This ensures all s.date references in queries work on both old and new DBs
try {
  // Only populate if date column exists but most rows are NULL/empty
  const nullCount = db.prepare("SELECT COUNT(*) as c FROM sales WHERE date IS NULL OR date = ''").get();
  if (nullCount && nullCount.c > 0) {
    db.prepare("UPDATE sales SET date = COALESCE(created_at, date, CURRENT_TIMESTAMP) WHERE date IS NULL OR date = ''").run();
  }
} catch (e) {
  // Ignore — column may not exist yet or other DB errors
}

try {
  db.exec(`ALTER TABLE sale_items ADD COLUMN cost_price REAL DEFAULT 0`);
} catch (e) {
  // Column already exists, ignore
}

try {
  db.exec(`ALTER TABLE sale_items ADD COLUMN profit REAL DEFAULT 0`);
} catch (e) {
  // Column already exists, ignore
}

// Migration: Add price_at_time for price snapshot (STEP 5)
try {
  db.exec(`ALTER TABLE sale_items ADD COLUMN price_at_time REAL DEFAULT 0`);
} catch (e) {
  // Column already exists
}

// Migration: Add debt, address, lat, lng to customers
try {
  db.exec(`ALTER TABLE customers ADD COLUMN debt REAL DEFAULT 0`);
} catch (e) {
  // Column already exists, ignore
}

try {
  db.exec(`ALTER TABLE customers ADD COLUMN address TEXT`);
} catch (e) {
  // Column already exists, ignore
}

try {
  db.exec(`ALTER TABLE customers ADD COLUMN lat REAL`);
} catch (e) {
  // Column already exists, ignore
}

try {
  db.exec(`ALTER TABLE customers ADD COLUMN lng REAL`);
} catch (e) {
  // Column already exists, ignore
}

try {
  db.exec(`ALTER TABLE customers ADD COLUMN note TEXT`);
} catch (e) {
  // Column already exists, ignore
}

// Migration: Add last_order_date to customers (for fast queries)
try {
  db.exec(`ALTER TABLE customers ADD COLUMN last_order_date TEXT`);
} catch (e) {
  // Column already exists, ignore
}

// Index for customer alerts (tìm khách lâu ngày chưa mua)
try {
  db.exec(`CREATE INDEX IF NOT EXISTS idx_customer_last_order ON customers(last_order_date)`);
} catch (e) {
  // Index may already exist, ignore
}

// Migration: Add archived column to customers (for soft-delete / lưu trữ)
try {
  db.exec(`ALTER TABLE customers ADD COLUMN archived INTEGER DEFAULT 0`);
} catch (e) {
  // Column already exists
}

// Migration: Add exclude_expected column to customers (bỏ qua khỏi doanh số kỳ vọng)
try {
  db.exec(`ALTER TABLE customers ADD COLUMN exclude_expected INTEGER DEFAULT 0`);
} catch (e) {
  // Column already exists
}

// Index for archived customers
try {
  db.exec(`CREATE INDEX IF NOT EXISTS idx_customers_archived ON customers(archived)`);
} catch (e) {
  // Index may already exist
}

// Sync migrations: Add updated_at for conflict detection ============
// updated_at dùng cho sync - detect conflict (last-write-wins)
const syncTables = [
  'customers', 'products', 'sales', 'expenses', 'payments',
  'keg_transactions_log', 'devices', 'prices', 'purchases', 'purchase_items'
];
syncTables.forEach(table => {
  try {
    db.exec(`ALTER TABLE ${table} ADD COLUMN updated_at TEXT`);
  } catch (e) {
    // Column already exists
  }
});

// Migration: Add type column to products (keg, pet, box)
try {
  db.exec(`ALTER TABLE products ADD COLUMN type TEXT DEFAULT 'keg'`);
} catch (e) {
  // Column already exists, ignore
}

// Migration: Add sell_price column to products (retail price fallback when prices table has no entry)
try {
  db.exec(`ALTER TABLE products ADD COLUMN sell_price REAL DEFAULT 0`);
} catch (e) {
  // Column already exists, ignore
}

// Migration: Add slug column to products (stable string ID replacing auto-increment)
// Also add slug to prices and sale_items so the chain stays consistent
try {
  db.exec(`ALTER TABLE products ADD COLUMN slug TEXT`);
} catch (e) {
  // Column already exists, ignore
}

// ========== SOFT DELETE MIGRATIONS ==========
// Migration: Add archived column to products (soft delete)
try {
  db.exec(`ALTER TABLE products ADD COLUMN archived INTEGER DEFAULT 0`);
} catch (e) {
  // Column already exists, ignore
}

// Migration: Add archived column to sales (soft delete)
try {
  db.exec(`ALTER TABLE sales ADD COLUMN archived INTEGER DEFAULT 0`);
} catch (e) {
  // Column already exists, ignore
}

// Migration: Add archived column to expenses (soft delete)
try {
  db.exec(`ALTER TABLE expenses ADD COLUMN archived INTEGER DEFAULT 0`);
} catch (e) {
  // Column already exists, ignore
}

// Migration: Add archived column to purchases (soft delete)
try {
  db.exec(`ALTER TABLE purchases ADD COLUMN archived INTEGER DEFAULT 0`);
} catch (e) {
  // Column already exists, ignore
}

// Migration: Add product_slug to prices (string-based product reference)
try {
  db.exec(`ALTER TABLE prices ADD COLUMN product_slug TEXT`);
} catch (e) {
  // Column already exists, ignore
}

// Migration: Add product_slug to sale_items (for historical records to stay readable)
try {
  db.exec(`ALTER TABLE sale_items ADD COLUMN product_slug TEXT`);
} catch (e) {
  // Column already exists, ignore
}

// Populate slug from product name for existing products (slug = lowercase, spaces→underscores, strip diacritics)
function toSlug(name) {
  if (!name) return '';
  return name.toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, '')
    .trim().replace(/\s+/g, '_');
}

// Seed slug for existing products without slug
try {
  const productsNeedingSlug = db.prepare("SELECT id, name FROM products WHERE slug IS NULL OR slug = ''").all();
  const updateSlug = db.prepare('UPDATE products SET slug = ? WHERE id = ?');
  productsNeedingSlug.forEach(function(p) {
    const slug = toSlug(p.name);
    if (slug) {
      updateSlug.run(slug, p.id);
    }
  });
} catch (e) {
}

// Seed product_slug in prices table (backfill from product slug)
try {
  const priceRows = db.prepare("SELECT pr.id, p.slug FROM prices pr JOIN products p ON pr.product_id = p.id WHERE pr.product_slug IS NULL OR pr.product_slug = ''").all();
  const updatePriceSlug = db.prepare('UPDATE prices SET product_slug = ? WHERE id = ?');
  priceRows.forEach(function(r) {
    if (r.slug) {
      updatePriceSlug.run(r.slug, r.id);
    }
  });
} catch (e) {
}

// Seed product_slug in sale_items table (backfill from product slug)
try {
  const itemRows = db.prepare("SELECT si.id, p.slug FROM sale_items si JOIN products p ON si.product_id = p.id WHERE si.product_slug IS NULL OR si.product_slug = ''").all();
  const updateItemSlug = db.prepare('UPDATE sale_items SET product_slug = ? WHERE id = ?');
  itemRows.forEach(function(r) {
    if (r.slug) {
      updateItemSlug.run(r.slug, r.id);
    }
  });
} catch (e) {
}

// Ensure unique slug constraint on products
try {
  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_products_slug ON products(slug)');
} catch (e) {
  // Index may already exist
}

// Customer monthly summary — DENORMALIZED, removed (replaced by real-time query on sales)
db.exec(`DROP TABLE IF EXISTS customer_monthly`);

// Payments table (theo dõi thanh toán công nợ)
db.exec(`
  CREATE TABLE IF NOT EXISTS payments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    customer_id INTEGER NOT NULL,
    amount REAL NOT NULL,
    date TEXT DEFAULT CURRENT_TIMESTAMP,
    note TEXT,
    FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE
  );
`);

// Sync Queue table (cho cloud sync)
db.exec(`
  CREATE TABLE IF NOT EXISTS sync_queue (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    entity TEXT NOT NULL,
    entity_id INTEGER NOT NULL,
    action TEXT NOT NULL,
    data TEXT,
    synced INTEGER DEFAULT 0,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP
  );
`);

// Sync metadata table (key-value store cho cloud sync)
db.exec(`
  CREATE TABLE IF NOT EXISTS sync_meta (
    key TEXT PRIMARY KEY,
    value TEXT
  );
`);

// Seed initial data if empty
const productCount = db.prepare('SELECT COUNT(*) as count FROM products').get();
if (productCount.count === 0) {
  // Seed products with cost_price (in VNĐ)
  const insertProduct = db.prepare('INSERT INTO products (name, stock, cost_price) VALUES (?, ?, ?)');
  insertProduct.run('Heineken Keg 30L', 50, 1800000);  // Cost: 1,800,000 VNĐ
  insertProduct.run('Carlsberg Keg 30L', 30, 1680000); // Cost: 1,680,000 VNĐ
  insertProduct.run('Guinness Keg 30L', 20, 1920000); // Cost: 1,920,000 VNĐ
  insertProduct.run('Stella Artois Keg 30L', 25, 2040000); // Cost: 2,040,000 VNĐ

  // Seed customers (deposit in VNĐ)
  const insertCustomer = db.prepare('INSERT INTO customers (name, phone, deposit, keg_balance) VALUES (?, ?, ?, ?)');
  insertCustomer.run("Quán Joe", '0901234567', 12000000, 5);
  insertCustomer.run('Quán Bar Địa Phương', '0902345678', 7200000, 3);
  insertCustomer.run('Nhà hàng Ven Sông', '0903456789', 19200000, 8);

  // Seed prices (in VNĐ)
  const insertPrice = db.prepare('INSERT INTO prices (customer_id, product_id, price) VALUES (?, ?, ?)');
  insertPrice.run(1, 1, 2880000);  // Quán Joe - Heineken
  insertPrice.run(1, 2, 2760000);  // Quán Joe - Carlsberg
  insertPrice.run(2, 1, 3000000);  // Quán Local - Heineken
  insertPrice.run(2, 3, 3120000);  // Quán Local - Guinness
  insertPrice.run(3, 1, 2640000);  // Riverside - Heineken
  insertPrice.run(3, 4, 3240000);  // Riverside - Stella

}

// Update existing sale_items with cost_price if empty
const itemsWithoutCost = db.prepare("SELECT si.* FROM sale_items si WHERE si.cost_price = 0 OR si.cost_price IS NULL").all();
if (itemsWithoutCost.length > 0) {
  const updateItem = db.prepare('UPDATE sale_items SET cost_price = ? WHERE id = ?');
  const getProduct = db.prepare('SELECT cost_price FROM products WHERE id = ?');
  itemsWithoutCost.forEach(item => {
    const product = getProduct.get(item.product_id);
    if (product && product.cost_price) {
      updateItem.run(product.cost_price, item.id);
    }
  });
}

// ==================== INDEXES ====================
// Tạo index để tăng tốc query (đặc biệt quan trọng khi dữ liệu nhiều)
try {
  db.exec(`CREATE INDEX IF NOT EXISTS idx_sales_date ON sales(date)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_sales_customer ON sales(customer_id)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_sale_items_sale ON sale_items(sale_id)`);
  // Unique index để tránh trùng giá cho cùng khách-sản phẩm
  // ⚠️ KHÔNG tạo thêm index thường trùng cột (customer_id, product_id) —
  // index UNIQUE này đã phục vụ đúng tra cứu. Xem migration 071.
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS idx_prices_unique ON prices(customer_id, product_id)`);
} catch (e) {
}

// Migration: Add type column to sales if not exists
try {
  db.exec(`ALTER TABLE sales ADD COLUMN type TEXT DEFAULT 'sale'`);
} catch (e) {
  // Column already exists
}

// Migration: Add note column to sales if not exists
try {
  db.exec(`ALTER TABLE sales ADD COLUMN note TEXT`);
} catch (e) {
  // Column already exists
}

// Migration: Add status column to sales if not exists
try {
  db.exec(`ALTER TABLE sales ADD COLUMN status TEXT DEFAULT 'completed'`);
} catch (e) {
  // Column already exists
}

// Migration: Add return tracking columns to sales if not exists
try {
  db.exec(`ALTER TABLE sales ADD COLUMN returned_amount REAL DEFAULT 0`);
} catch (e) {
  // Column already exists
}

try {
  db.exec(`ALTER TABLE sales ADD COLUMN returned_quantity INTEGER DEFAULT 0`);
} catch (e) {
  // Column already exists
}

// Lợi nhuận của hàng đã trả (POST /api/sales/:id/return-items dùng cột này)
try {
  db.exec(`ALTER TABLE sales ADD COLUMN returned_profit REAL DEFAULT 0`);
} catch (e) {
  // Column already exists
}

// Migration: Add routing columns for real driving distance/duration
try {
  db.exec(`ALTER TABLE sales ADD COLUMN distance_km REAL`);
} catch (e) {
  // Column already exists
}

try {
  db.exec(`ALTER TABLE sales ADD COLUMN duration_min INTEGER`);
} catch (e) {
  // Column already exists
}

try {
  db.exec(`ALTER TABLE sales ADD COLUMN route_index INTEGER DEFAULT 0`);
} catch (e) {
  // Column already exists
}

try {
  db.exec(`ALTER TABLE sales ADD COLUMN route_polyline TEXT`);
} catch (e) {
  // Column already exists
}

// Migration: Add damaged_stock column to products if not exists
try {
  db.exec(`ALTER TABLE products ADD COLUMN damaged_stock INTEGER DEFAULT 0`);
} catch (e) {
  // Column already exists
}

// Migration: Create damaged_products table if not exists
try {
  db.exec(`
    CREATE TABLE IF NOT EXISTS damaged_products (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL,
      quantity INTEGER NOT NULL,
      reason TEXT,
      date TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE
    )
  `);
} catch (e) {
  // Table already exists
}

// Devices table for managing equipment (tủ nằm, tủ đứng)
try {
  db.exec(`
    CREATE TABLE IF NOT EXISTS devices (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      type TEXT NOT NULL CHECK(type IN ('horizontal', 'vertical')),
      serial_number TEXT,
      status TEXT DEFAULT 'available' CHECK(status IN ('available', 'in_use', 'maintenance')),
      customer_id INTEGER,
      assigned_date TEXT,
      note TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE SET NULL
    )
  `);
} catch (e) {
  // Table already exists
}

// Index for devices table (tối ưu truy vấn)
try {
  db.exec(`CREATE INDEX IF NOT EXISTS idx_devices_status ON devices(status)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_devices_type ON devices(type)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_devices_customer ON devices(customer_id)`);
} catch (e) {
  // Indexes may already exist
}

// Settings table for app configuration
try {
  db.exec(`
    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT
    )
  `);

  // Insert default values if not exists
  const defaults = [
    ['delivery_cost_per_km', '3000'],
    ['delivery_base_cost', '0'],
    ['distributor_lat', '10.8231'],
    ['distributor_lng', '106.6297']
  ];

  const insertSetting = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  defaults.forEach(([key, value]) => insertSetting.run(key, value));
} catch (e) {
}

// Expense Categories table — loại chi phí tự thêm, lưu trên server
try {
  db.exec(`
    CREATE TABLE IF NOT EXISTS expense_categories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      icon TEXT DEFAULT '📋',
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `);
} catch (e) {
}

// Migrate expense_categories — add icon column if missing
try {
  const cols = db.prepare("PRAGMA table_info(expense_categories)").all();
  if (!cols.find(c => c.name === 'icon')) {
    db.exec('ALTER TABLE expense_categories ADD COLUMN icon TEXT DEFAULT \'📋\'');
  }
} catch (e) {
}

// Expenses table for tracking operational costs
try {
  db.exec(`
    CREATE TABLE IF NOT EXISTS expenses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      category TEXT NOT NULL,
      type TEXT DEFAULT 'other',
      amount REAL NOT NULL,
      description TEXT,
      date TEXT DEFAULT CURRENT_TIMESTAMP,
      time TEXT DEFAULT CURRENT_TIMESTAMP,
      km INTEGER,
      order_id INTEGER,
      is_auto INTEGER DEFAULT 0,
      ref_type TEXT,
      ref_id INTEGER,
      ref_key TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `);

  // Audit log for product stock changes (import/export/adjust/delete/return)
  db.exec(`
    CREATE TABLE IF NOT EXISTS product_audit_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      product_id INTEGER NOT NULL,
      type TEXT NOT NULL,          -- 'import' | 'export' | 'restore' | 'adjust'
      quantity INTEGER NOT NULL,   -- số lượng thay đổi (dương=cộng, âm=trừ)
      reason TEXT,                 -- 'purchase' | 'sale' | 'sale_delete' | 'return' | 'adjust' | 'manual'
      ref_id INTEGER,              -- purchase_id / sale_id / null
      ref_type TEXT,               -- 'purchase' | 'sale' | null
      customer_name TEXT,
      note TEXT,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `);
  // ⚠️ KHÔNG tạo `idx_product_audit_product` ở đây: index
  // `idx_product_audit_prod_created` (product_id, created_at DESC) đã phục vụ
  // đúng tra cứu → tạo thêm index trùng cột chỉ tốn disk + chậm ghi.
  // Xem migration 071 (drop_duplicate_indexes) và migration 056.

  // Create index for faster date queries
  db.exec(`CREATE INDEX IF NOT EXISTS idx_expenses_date ON expenses(date)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_expenses_category ON expenses(category)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_expenses_type ON expenses(type)`);
} catch (e) {
}

// Sessions table for daily session grouping (STEP 1 - Session Layer)
try {
  db.exec(`
    CREATE TABLE IF NOT EXISTS sessions (
      id TEXT PRIMARY KEY,
      date TEXT UNIQUE NOT NULL,
      orders TEXT,
      expenses TEXT,
      total_revenue REAL DEFAULT 0,
      total_expense REAL DEFAULT 0,
      profit REAL DEFAULT 0,
      created_at INTEGER,
      updated_at INTEGER
    )
  `);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_sessions_date ON sessions(date)`);
} catch (e) {
  // Sessions table may already exist
}

// Migration: Add new expense fields if not exists
try {
  db.exec(`ALTER TABLE expenses ADD COLUMN type TEXT DEFAULT 'other'`);
} catch (e) {
  // Column already exists
}

try {
  db.exec(`ALTER TABLE expenses ADD COLUMN time TEXT DEFAULT CURRENT_TIMESTAMP`);
} catch (e) {
  // Column already exists
}

try {
  db.exec(`ALTER TABLE expenses ADD COLUMN km INTEGER`);
} catch (e) {
  // Column already exists
}

try {
  db.exec(`ALTER TABLE expenses ADD COLUMN order_id INTEGER`);
} catch (e) {
  // Column already exists
}

try {
  db.exec(`ALTER TABLE expenses ADD COLUMN is_auto INTEGER DEFAULT 0`);
} catch (e) {
  // Column already exists
}

// Migration: DB cũ có thể tạo bảng expenses trước khi có cột category → mọi query GROUP BY category sẽ lỗi
try {
  db.exec(`ALTER TABLE expenses ADD COLUMN category TEXT DEFAULT 'Khác'`);
} catch (e) {
  // Column already exists
}
try {
  db.exec(`UPDATE expenses SET category = 'Khác' WHERE category IS NULL OR TRIM(category) = ''`);
} catch (e) {
  // ignore
}

// (keg_inventory table removed — keg_stats is the single source of truth for keg state)
  // Migration: Add keg_inventory_balance setting if not exists
try {
  db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)').run('keg_inventory_balance', '0');
} catch (e) {
  // Setting may already exist
}

// Migration: Add monthly_expected setting if not exists (kỳ vọng bình/tháng chung)
try {
  db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)').run('monthly_expected', '200');
} catch (e) {
  // Setting may already exist
}

// Migration: Add box_to_keg_ratio setting (quy đổi box -> bình)
try {
  db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)').run('box_to_keg_ratio', '23');
} catch (e) {
  // Setting may already exist
}

// Migration: Add max_debt_per_customer setting (giới hạn công nợ mặc định)
try {
  db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)').run('max_debt_per_customer', '5000000');
} catch (e) {
  // Setting may already exist
}

// ── Sổ công nợ: ghi nợ NGAY khi tạo đơn (mô hình 2026-11-13) ────────────────
// `debt_record_on_create` = '1' → mọi đơn có khách đều phát sinh công nợ khi
//   TẠO đơn (không đợi giao xong). Bạn nhập thanh toán khi đã nhận tiền.
// `debt_max_limit_enabled` = '0' → hạn mức công nợ chỉ CẢNH BÁO, không chặn
//   bán hàng. Đặt '1' nếu muốn chặn khi vượt `max_debt_per_customer`.
try {
  db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)').run('debt_record_on_create', '1');
  db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)').run('debt_max_limit_enabled', '0');
} catch (e) {
  // Setting may already exist
}

// Keg Stats table - Centralized keg state management
db.exec(`
  CREATE TABLE IF NOT EXISTS keg_stats (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    inventory INTEGER DEFAULT 0,
    empty_collected INTEGER DEFAULT 0,
    customer_holding INTEGER DEFAULT 0,
    lost INTEGER DEFAULT 0,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT single_row CHECK (id = 1)
  );
`);

// Add lost column if not exists (migration)
try {
  db.exec(`ALTER TABLE keg_stats ADD COLUMN lost INTEGER DEFAULT 0`);
} catch (e) {
  // Column may already exist
}

// Initialize keg_stats with single row if empty
try {
  const count = db.prepare('SELECT COUNT(*) as count FROM keg_stats').get();
  if (count.count === 0) {
    db.prepare('INSERT INTO keg_stats (id, inventory, empty_collected, customer_holding) VALUES (1, 0, 0, 0)').run();
  }
} catch (e) {
  // May already exist
}

// Index for keg_stats
try {
  db.exec(`CREATE INDEX IF NOT EXISTS idx_keg_stats ON keg_stats(id)`);
} catch (e) {
  // Index may exist
}

// Keg Transactions Log table - for tracking all keg movements
db.exec(`
  CREATE TABLE IF NOT EXISTS keg_transactions_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    type TEXT NOT NULL CHECK(type IN ('deliver', 'collect', 'import', 'adjust', 'sell_empty', 'gift', 'lost', 'replacement', 'sale_delete')),
    quantity INTEGER NOT NULL,
    exchanged INTEGER DEFAULT 0,
    purchased INTEGER DEFAULT 0,
    customer_id INTEGER,
    customer_name TEXT,
    inventory_after INTEGER NOT NULL,
    empty_after INTEGER NOT NULL,
    holding_after INTEGER NOT NULL,
    lost_after INTEGER DEFAULT 0,
    note TEXT,
    date TEXT DEFAULT CURRENT_TIMESTAMP
  );
`);

// (keg_transactions_log table and indexes already created at top of file)
// Index for keg_transactions_log (keg_log table removed — use keg_transactions_log)
try {
  db.exec(`ALTER TABLE sale_items ADD COLUMN updated_at TEXT`);
} catch (e) {
  // Column already exists
}

try {
  db.exec(`ALTER TABLE sale_items ADD COLUMN created_at TEXT DEFAULT CURRENT_TIMESTAMP`);
} catch (e) {
  // Column already exists
}

// ========== CONSTRAINTS: CHECK enums ==========
// Add CHECK constraints for columns that accept limited values
// These are idempotent — harmless if constraint already exists
const addConstraint = (sql) => {
  try { db.exec(sql); } catch (e) { /* already exists or table missing */ }
};

addConstraint(`ALTER TABLE sales ADD CONSTRAINT chk_sales_type  CHECK (type  IN ('sale','replacement','gift'))`);
addConstraint(`ALTER TABLE sales ADD CONSTRAINT chk_sales_status CHECK (status IN ('completed','returned'))`);
addConstraint(`ALTER TABLE products ADD CONSTRAINT chk_products_type CHECK (type IN ('keg','pet','box'))`);

// ========== ADDITIONAL INDEXES ==========
const addIndex = (sql) => {
  try { db.exec(sql); } catch (e) { /* already exists */ }
};
addIndex(`CREATE INDEX IF NOT EXISTS idx_sales_date_type ON sales(date, type)`);
addIndex(`CREATE INDEX IF NOT EXISTS idx_sale_items_product ON sale_items(product_id)`);
addIndex(`CREATE INDEX IF NOT EXISTS idx_expenses_date ON expenses(date)`);
addIndex(`CREATE INDEX IF NOT EXISTS idx_products_archived ON products(archived)`);
addIndex(`CREATE INDEX IF NOT EXISTS idx_sales_archived ON sales(archived)`);
addIndex(`CREATE INDEX IF NOT EXISTS idx_expenses_archived ON expenses(archived)`);
addIndex(`CREATE INDEX IF NOT EXISTS idx_purchases_archived ON purchases(archived)`);
// PERFORMANCE: Missing indexes identified during codebase scan
// sync_queue: queries filter by synced=0, entity, or both
addIndex(`CREATE INDEX IF NOT EXISTS idx_sync_queue_synced ON sync_queue(synced)`);
addIndex(`CREATE INDEX IF NOT EXISTS idx_sync_queue_entity_synced ON sync_queue(entity, synced)`);
// payments: debt report aggregates by customer_id
addIndex(`CREATE INDEX IF NOT EXISTS idx_payments_customer ON payments(customer_id)`);
addIndex(`CREATE INDEX IF NOT EXISTS idx_payments_date ON payments(payment_date)`);
// sales: filter by sale_type
addIndex(`CREATE INDEX IF NOT EXISTS idx_sales_type ON sales(sale_type)`);
// keg_transactions_log: compound index for type+date queries
addIndex(`CREATE INDEX IF NOT EXISTS idx_keg_tx_log_type_date ON keg_transactions_log(type, date DESC)`);
addIndex(`CREATE INDEX IF NOT EXISTS idx_keg_tx_log_customer_date ON keg_transactions_log(customer_id, date DESC)`);

// ========== AUTO BACKUP — runs every day at 2 AM ==========
// Script CLI/backfill/test chỉ cần DB, không cần cron 2AM. Bật qua bằng
// env var DISABLE_BACKGROUND_JOBS=1 để process có thể thoát bình thường
// (node-cron giữ event loop sống → script bị treo).
const _disableBackgroundJobs =
  process.env.DISABLE_BACKGROUND_JOBS === '1' ||
  process.env.DISABLE_BACKGROUND_JOBS === 'true';

if (!_disableBackgroundJobs) {
  try {
    const cron = require('node-cron');
    const backupDir = path.join(__dirname, 'backups');
    if (!fs.existsSync(backupDir)) fs.mkdirSync(backupDir, { recursive: true });

    cron.schedule('0 2 * * *', () => {
      const timestamp = new Date().toISOString().slice(0, 10);
      const backupPath = path.join(backupDir, `db_${timestamp}.sqlite`);
      try {
        db.backup(backupPath);
        logger.log('[BACKUP] SQLite backup saved:', backupPath);
      } catch (e) {
        logger.error('[BACKUP] Failed:', e.message);
      }
      // Giữ 7 ngày gần nhất. Bản cũ hơn bị xóa.
      try {
        const { pruneBackupDir } = require('./src/utils/backupRetention');
        const { removed } = pruneBackupDir(backupDir);
        if (removed.length) logger.log('[BACKUP] Pruned', removed.length, 'file(s) older than 7 days');
      } catch (e) {
        logger.error('[BACKUP] Prune failed:', e.message);
      }
    }, { timezone: 'Asia/Ho_Chi_Minh' });

    logger.log('[BACKUP] Daily cron scheduled (2 AM)');
  } catch (e) {
    logger.log('[BACKUP] node-cron not available, auto-backup disabled');
  }
}

// ========== EXPORT HELPERS for other modules ==========
// logKegTransaction — unified function used by kegs.js, payments.js, stock.js
function logKegTransaction(type, quantity, state, opts = {}) {
  // Dùng AuditService (lõi ghi log thống nhất) → tự có actor + IP +
  // ngày nghiệp vụ VN. FAIL-OPEN: lỗi log không làm hỏng thao tác chính.
  try {
    const AuditService = require('./src/services/AuditService');
    return AuditService.logKeg({
      type,
      quantity,
      exchanged: opts.exchanged || 0,
      purchased: opts.purchased || 0,
      customerId: opts.customerId,
      customerName: opts.customerName,
      inventoryAfter: state.inventory,
      emptyAfter: state.emptyCollected,
      holdingAfter: state.customerHolding,
      note: opts.note,
      req: opts.req,
      actor: opts.actor,
    });
  } catch (e) {
    logger.error('logKegTransaction error:', e.message);
    return null;
  }
}

// getVietnamDateStr already added at top of file — see above
module.exports = db;
module.exports.getVietnamDateStr = getVietnamDateStr;
module.exports.getVietnamTimeStr = getVietnamTimeStr;
module.exports.getBusinessDateStr = getBusinessDateStr;
module.exports.getBusinessDateFor = getBusinessDateFor;
module.exports.getBusinessCutoffHour = getBusinessCutoffHour;
module.exports.logKegTransaction = logKegTransaction;
module.exports.toSlug = toSlug;

// ========== PROMOTION SYSTEM MIGRATIONS ==========
// Thêm fields cho khuyến mãi quán mới và thưởng doanh số tháng

// Customers: first_order_date (ngày đơn đầu tiên)
try {
  db.exec(`ALTER TABLE customers ADD COLUMN first_order_date TEXT`);
} catch (e) { /* already exists */ }

// Backfill first_order_date cho khách cũ (khách đã có đơn hàng trước khi có migration)
// Điều kiện: khách có sales và first_order_date = NULL → lấy ngày đơn đầu tiên
try {
  db.prepare(`
    UPDATE customers
    SET first_order_date = (
      SELECT MIN(s.date) FROM sales s
      WHERE s.customer_id = customers.id
        AND s.type = 'sale'
        AND s.archived = 0
    )
    WHERE first_order_date IS NULL
      AND EXISTS (
        SELECT 1 FROM sales s
        WHERE s.customer_id = customers.id
          AND s.type = 'sale'
          AND s.archived = 0
      )
  `).run();
} catch (e) { /* ignore errors */ }

// Customers: monthly_purchased_liters (tổng lít mua trong tháng - denormalized cho performance)
try {
  db.exec(`ALTER TABLE customers ADD COLUMN monthly_purchased_liters REAL DEFAULT 0`);
} catch (e) { /* already exists */ }

// Customers: reward_tier (NONE | BONUS_10L | BONUS_20L)
try {
  db.exec(`ALTER TABLE customers ADD COLUMN reward_tier TEXT DEFAULT 'NONE'`);
} catch (e) { /* already exists */ }

// Customers: reward_claimed (đã nhận thưởng tháng chưa)
try {
  db.exec(`ALTER TABLE customers ADD COLUMN reward_claimed INTEGER DEFAULT 0`);
} catch (e) { /* already exists */ }

// Customers: reward_claimed_at
try {
  db.exec(`ALTER TABLE customers ADD COLUMN reward_claimed_at TEXT`);
} catch (e) { /* already exists */ }

// Sales: promo_free_liters (tổng lít được tặng trong đơn này)
try {
  db.exec(`ALTER TABLE sales ADD COLUMN promo_free_liters REAL DEFAULT 0`);
} catch (e) { /* already exists */ }

// Sales: promo_type (NEW_SHOP | MONTHLY_BONUS | null)
try {
  db.exec(`ALTER TABLE sales ADD COLUMN promo_type TEXT`);
} catch (e) { /* already exists */ }

// Sales: reward_liters_used (lít thưởng tháng đã dùng trong đơn)
try {
  db.exec(`ALTER TABLE sales ADD COLUMN reward_liters_used REAL DEFAULT 0`);
} catch (e) { /* already exists */ }

// Reward History table - lưu lịch sử nhận thưởng tháng
db.exec(`
  CREATE TABLE IF NOT EXISTS reward_history (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    customer_id INTEGER NOT NULL,
    reward_tier TEXT NOT NULL,
    reward_liters INTEGER NOT NULL,
    claimed_at TEXT DEFAULT CURRENT_TIMESTAMP,
    note TEXT,
    FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE
  )
`);
try {
  db.exec(`CREATE INDEX IF NOT EXISTS idx_reward_history_customer ON reward_history(customer_id)`);
} catch (e) { /* index may exist */ }

// Promotions table - quản lý khuyến mãi
db.exec(`
  CREATE TABLE IF NOT EXISTS promotions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    description TEXT,
    type TEXT DEFAULT 'percentage',
    value REAL DEFAULT 0,
    min_order_value REAL,
    max_discount REAL,
    customer_tier TEXT,
    customer_segments TEXT,
    product_id INTEGER,
    buy_quantity INTEGER,
    get_quantity INTEGER,
    active INTEGER DEFAULT 1,
    start_date TEXT,
    end_date TEXT,
    priority INTEGER DEFAULT 0,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT
  )
`);
try {
  db.exec(`CREATE INDEX IF NOT EXISTS idx_promotions_active ON promotions(active)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_promotions_dates ON promotions(start_date, end_date)`);
} catch (e) { /* indexes may exist */ }


// ================================================================
// PROMOTION SYSTEM v3 — ADMIN SETTINGS PAGE
// ================================================================

// Customers: promotionEnabled flag
try {
  db.exec(`ALTER TABLE customers ADD COLUMN promotion_enabled INTEGER DEFAULT 1`);
} catch (e) { /* already exists */ }

// Customer-level promotion overrides — cho phép bật/tắt riêng từng loại khuyến mãi
try {
  db.exec(`ALTER TABLE customers ADD COLUMN new_shop_enabled INTEGER DEFAULT 1`);
} catch (e) { /* already exists */ }
try {
  db.exec(`ALTER TABLE customers ADD COLUMN reward_enabled INTEGER DEFAULT 1`);
} catch (e) { /* already exists */ }

// Promotion Settings table — lưu config hệ thống khuyến mãi
db.exec(`
  CREATE TABLE IF NOT EXISTS promotion_settings (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    -- KHUYEN MÃI QUAN MOI
    -- "Quán mới" = THÁNG MỞ quán (tháng có created_at) — không dùng new_shop_days
    new_shop_enabled INTEGER DEFAULT 1,
    new_shop_days INTEGER DEFAULT 30,  -- legacy, không còn dùng
    new_shop_gold_buy INTEGER DEFAULT 10,
    new_shop_gold_free INTEGER DEFAULT 1,
    new_shop_black_buy INTEGER DEFAULT 20,
    new_shop_black_free INTEGER DEFAULT 1,
    -- THUONG DOANH SO
    reward_enabled INTEGER DEFAULT 1,
    -- reward_tiers stored as JSON array: [{threshold: 300, reward: 10}, {threshold: 500, reward: 20}]
    reward_tiers TEXT DEFAULT '[{"threshold":300,"reward":10},{"threshold":500,"reward":20}]',
    -- updated_at for cache busting
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT single_row CHECK (id = 1)
  )
`);
try {
  db.exec(`CREATE INDEX IF NOT EXISTS idx_promotion_settings ON promotion_settings(id)`);
} catch (e) { /* index may exist */ }

// Seed default settings if empty
try {
  const count = db.prepare('SELECT COUNT(*) as c FROM promotion_settings').get();
  if (count.c === 0) {
    db.prepare('INSERT INTO promotion_settings (id) VALUES (1)').run();
    logger.log('[PROMOTION] Seeded default promotion_settings');
  }
} catch (e) { /* may already exist */ }

// Migration: Add start_date/end_date columns if not exists (for promotion validity period)
try {
  const cols = db.prepare("PRAGMA table_info(promotion_settings)").all();
  const colNames = cols.map(c => c.name);
  if (!colNames.includes('start_date')) {
    db.exec("ALTER TABLE promotion_settings ADD COLUMN start_date TEXT");
    logger.log('[PROMOTION] Added start_date column');
  }
  if (!colNames.includes('end_date')) {
    db.exec("ALTER TABLE promotion_settings ADD COLUMN end_date TEXT");
    logger.log('[PROMOTION] Added end_date column');
  }
} catch (e) {
  logger.error('[PROMOTION] Migration start_date/end_date failed:', e.message);
}

// Customer Monthly Reward Tracking table — theo dõi sản lượng tháng theo từng khách
db.exec(`
  CREATE TABLE IF NOT EXISTS customer_monthly_stats (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    customer_id INTEGER NOT NULL,
    year INTEGER NOT NULL,
    month INTEGER NOT NULL,
    purchased_liters REAL DEFAULT 0,
    reward_tier TEXT DEFAULT 'NONE',
    reward_claimed INTEGER DEFAULT 0,
    reward_claimed_at TEXT,
    reward_claimed_liters REAL DEFAULT 0,
    reward_claimed_sale_id INTEGER,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(customer_id, year, month)
  )
`);
try {
  db.exec(`CREATE INDEX IF NOT EXISTS idx_customer_monthly_customer ON customer_monthly_stats(customer_id, year, month)`);
} catch (e) { /* index may exist */ }

// ========== BIA INOX V2: Tách sản lượng vàng/đen ==========
// customer_monthly_stats: cột purchased_yellow_liters, purchased_black_liters
try {
  db.exec(`ALTER TABLE customer_monthly_stats ADD COLUMN purchased_yellow_liters REAL DEFAULT 0`);
} catch (e) { /* already exists */ }
try {
  db.exec(`ALTER TABLE customer_monthly_stats ADD COLUMN purchased_black_liters REAL DEFAULT 0`);
} catch (e) { /* already exists */ }

// reward_history: cột reward_yellow_liters, reward_black_liters (lưu từng phần riêng khi SEPARATE)
try {
  db.exec(`ALTER TABLE reward_history ADD COLUMN reward_yellow_liters REAL DEFAULT 0`);
} catch (e) { /* already exists */ }
try {
  db.exec(`ALTER TABLE reward_history ADD COLUMN reward_black_liters REAL DEFAULT 0`);
} catch (e) { /* already exists */ }

// pending_rewards: cột reward_yellow_liters, reward_black_liters
try {
  db.exec(`ALTER TABLE pending_rewards ADD COLUMN reward_yellow_liters REAL DEFAULT 0`);
} catch (e) { /* already exists */ }
try {
  db.exec(`ALTER TABLE pending_rewards ADD COLUMN reward_black_liters REAL DEFAULT 0`);
} catch (e) { /* already exists */ }
// pending_rewards: thêm cột mode (NONE / YELLOW_ONLY / BLACK_ONLY / SEPARATE / MIXED)
try {
  db.exec(`ALTER TABLE pending_rewards ADD COLUMN mode TEXT DEFAULT 'MIXED'`);
} catch (e) { /* already exists */ }

// Cột khấu trừ thưởng. Migration 073 cũng thêm chúng, nhưng chuỗi migration
// dừng sớm trên DB mới (thiếu auth_sessions) nên thêm tại đây để truy vấn sản lượng chạy được.
try {
  const saleItemCols = db.prepare('PRAGMA table_info(sale_items)').all().map((col) => col.name);
  const ensureSaleItemColumn = (name, ddl) => {
    if (!saleItemCols.includes(name)) db.exec(ddl);
  };
  ensureSaleItemColumn('paid_quantity', 'ALTER TABLE sale_items ADD COLUMN paid_quantity REAL DEFAULT 0');
  ensureSaleItemColumn('reward_quantity', 'ALTER TABLE sale_items ADD COLUMN reward_quantity REAL DEFAULT 0');
  ensureSaleItemColumn('reward_source', 'ALTER TABLE sale_items ADD COLUMN reward_source TEXT DEFAULT NULL');
  ensureSaleItemColumn('reward_month', 'ALTER TABLE sale_items ADD COLUMN reward_month INTEGER DEFAULT NULL');
  ensureSaleItemColumn('reward_year', 'ALTER TABLE sale_items ADD COLUMN reward_year INTEGER DEFAULT NULL');
  ensureSaleItemColumn('delivered_quantity', 'ALTER TABLE sale_items ADD COLUMN delivered_quantity REAL DEFAULT 0');
} catch (e) { /* sale_items chưa có */ }

// Seed customer_monthly_stats cho các tháng trước (backfill)
try {
  // Get all customers and their monthly purchased liters
  const customers = db.prepare('SELECT id FROM customers WHERE archived = 0').all();
  const now = new Date();
  const currentYear = now.getFullYear();
  const currentMonth = now.getMonth() + 1; // 1-based

  for (const cust of customers) {
    for (let m = 1; m <= currentMonth; m++) {
      const liters = db.prepare(`
        SELECT COALESCE(SUM(${PAID_QUANTITY_SQL}), 0) as total
        FROM sales s
        JOIN sale_items si ON si.sale_id = s.id
        JOIN products p ON p.id = si.product_id
        WHERE s.customer_id = ?
          AND s.type = 'sale'
          AND s.archived = 0
          AND s.promo_type IS DISTINCT FROM 'MONTHLY_BONUS'
          AND si.price > 0
          AND p.type = 'keg'
          AND strftime('%Y', s.date) = ?
          AND strftime('%m', s.date) = ?
      `).get(String(cust.id), String(currentYear), String(m).padStart(2, '0'));

      db.prepare(`
        INSERT OR IGNORE INTO customer_monthly_stats
          (customer_id, year, month, purchased_liters)
        VALUES (?, ?, ?, ?)
      `).run(cust.id, currentYear, m, liters ? liters.total : 0);
    }
  }
  logger.log('[PROMOTION] Backfilled customer_monthly_stats for', customers.length, 'customers');
} catch (e) {
  logger.log('[PROMOTION] customer_monthly_stats backfill note:', e.message);
}

// ============================================================
// PENDING REWARDS TABLE
// Lưu thưởng chưa trả - sẽ tự động thêm vào hóa đơn đầu tiên của tháng tiếp theo
// ============================================================
db.exec(`
  CREATE TABLE IF NOT EXISTS pending_rewards (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    customer_id INTEGER NOT NULL,
    reward_month INTEGER NOT NULL,
    reward_year INTEGER NOT NULL,
    reward_liters REAL NOT NULL,
    reward_tier TEXT,
    product_id INTEGER,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    UNIQUE(customer_id, reward_month, reward_year)
  )
`);
try {
  db.exec(`CREATE INDEX IF NOT EXISTS idx_pending_rewards_customer ON pending_rewards(customer_id)`);
} catch (e) { /* index may exist */ }
try { db.exec(`ALTER TABLE pending_rewards ADD COLUMN reward_yellow_liters REAL DEFAULT 0`); } catch (e) { /* already exists */ }
try { db.exec(`ALTER TABLE pending_rewards ADD COLUMN reward_black_liters REAL DEFAULT 0`); } catch (e) { /* already exists */ }
try { db.exec(`ALTER TABLE pending_rewards ADD COLUMN mode TEXT DEFAULT 'MIXED'`); } catch (e) { /* already exists */ }

// Backfill promotionEnabled for existing customers (default to 1 = enabled)
try {
  db.exec(`UPDATE customers SET promotion_enabled = 1 WHERE promotion_enabled IS NULL`);
} catch (e) { /* ignore */ }

// Seed promotion_enabled = 0 for known inactive customers (those with old promotion data)
try {
  // Check if any customers were previously excluded from promotions
  const excluded = db.prepare(`
    SELECT COUNT(*) as c FROM customers
    WHERE archived = 0
      AND (SELECT COUNT(*) FROM sales WHERE customer_id = customers.id AND promo_type IS NOT NULL) = 0
      AND (SELECT COUNT(*) FROM sales WHERE customer_id = customers.id AND type = 'sale') > 10
  `).get();
  // Only disable if there's a clear pattern — for now, keep all enabled
  logger.log('[PROMOTION] Existing customers with promotions:', excluded ? excluded.c : 0);
} catch (e) { /* ignore */ }


// ============================================================
// SALES STAFF & COMMISSION SYSTEM
// Quản lý nhân viên sales và tính hoa hồng/lương
// ============================================================

// Bảng nhân viên sales
db.exec(`
  CREATE TABLE IF NOT EXISTS sales_staff (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    phone TEXT,
    email TEXT,
    active INTEGER DEFAULT 1,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP
  )
`);

// Bảng theo dõi gán khách hàng cho sales (ai mở cửa hàng nào)
db.exec(`
  CREATE TABLE IF NOT EXISTS customer_sales_assignments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    customer_id INTEGER NOT NULL,
    sales_id INTEGER NOT NULL,
    assigned_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE,
    FOREIGN KEY (sales_id) REFERENCES sales_staff(id) ON DELETE CASCADE
  )
`);

// Bảng cấu hình hoa hồng theo sản phẩm
db.exec(`
  CREATE TABLE IF NOT EXISTS sales_product_commission (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    product_id INTEGER,
    product_type TEXT,
    salary_per_liter REAL DEFAULT 1000,
    active INTEGER DEFAULT 1,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE SET NULL
  )
`);

// Bảng cấu hình hoa hồng mở cửa hàng (mặc định 500.000đ)
db.exec(`
  CREATE TABLE IF NOT EXISTS sales_commission_config (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    new_shop_commission REAL DEFAULT 500000,
    new_shop_window_days INTEGER DEFAULT 30,
    new_shop_min_keg_liters REAL DEFAULT 200,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP
  )
`);

// Bảng hoa hồng mở cửa hàng (theo dõi đã trả chưa)
db.exec(`
  CREATE TABLE IF NOT EXISTS sales_commissions (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sales_id INTEGER NOT NULL,
    customer_id INTEGER NOT NULL,
    sale_id INTEGER,
    type TEXT DEFAULT 'new_shop',
    amount REAL NOT NULL,
    status TEXT DEFAULT 'pending',
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    paid_at TEXT,
    note TEXT,
    FOREIGN KEY (sales_id) REFERENCES sales_staff(id) ON DELETE CASCADE,
    FOREIGN KEY (customer_id) REFERENCES customers(id) ON DELETE CASCADE,
    FOREIGN KEY (sale_id) REFERENCES sales(id) ON DELETE SET NULL
  )
`);

// Bảng lương tháng của sales
db.exec(`
  CREATE TABLE IF NOT EXISTS sales_monthly_salary (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    sales_id INTEGER NOT NULL,
    year INTEGER NOT NULL,
    month INTEGER NOT NULL,
    total_liters REAL DEFAULT 0,
    salary_per_liter REAL DEFAULT 1000,
    salary_amount REAL DEFAULT 0,
    commission_amount REAL DEFAULT 0,
    total_amount REAL DEFAULT 0,
    status TEXT DEFAULT 'pending',
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    paid_at TEXT,
    FOREIGN KEY (sales_id) REFERENCES sales_staff(id) ON DELETE CASCADE,
    UNIQUE(sales_id, year, month)
  )
`);

// Khởi tạo config mặc định
try {
  db.exec(`INSERT OR IGNORE INTO sales_commission_config (id, new_shop_commission, new_shop_window_days, new_shop_min_keg_liters) VALUES (1, 500000, 30, 200)`);
  db.exec(`ALTER TABLE sales_commission_config ADD COLUMN new_shop_window_days INTEGER DEFAULT 30`);
} catch (e) { /* ignore */ }
try {
  db.exec(`ALTER TABLE sales_commission_config ADD COLUMN new_shop_min_keg_liters REAL DEFAULT 200`);
} catch (e) { /* ignore */ }

// Dọn cấu hình hoa hồng trùng (giữ bản ghi id nhỏ nhất cho mỗi cặp product_id + product_type)
try {
  db.exec(`
    DELETE FROM sales_product_commission
    WHERE id NOT IN (
      SELECT MIN(id) FROM sales_product_commission
      GROUP BY COALESCE(product_id, -1), product_type
    )
  `);
} catch (e) { /* ignore */ }

// Chỉ tạo mặc định khi bảng trống (lần đầu cài đặt, không tự thêm lại khi restart)
try {
  const commissionCount = db.prepare('SELECT COUNT(*) as c FROM sales_product_commission').get();
  if (commissionCount.c === 0) {
    db.prepare(`INSERT INTO sales_product_commission (product_type, salary_per_liter) VALUES ('all', 1000)`).run();
  }
} catch (e) { /* ignore */ }

// Indexes cho sales staff
try {
  db.exec(`CREATE INDEX IF NOT EXISTS idx_customer_sales ON customer_sales_assignments(customer_id)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_sales_assignments ON customer_sales_assignments(sales_id)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_commissions_sales ON sales_commissions(sales_id)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_salary_sales ON sales_monthly_salary(sales_id)`);
} catch (e) { /* ignore */ }

// ============================================================
// STAFF SALARY CONFIG - Cấu hình lương riêng cho từng nhân viên theo loại sản phẩm
// ============================================================

// Bảng cấu hình lương theo loại sản phẩm cho từng nhân viên
db.exec(`
  CREATE TABLE IF NOT EXISTS staff_salary_config (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    staff_id INTEGER NOT NULL,
    product_type TEXT NOT NULL,
    salary_per_liter REAL NOT NULL,
    active INTEGER DEFAULT 1,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (staff_id) REFERENCES sales_staff(id) ON DELETE CASCADE,
    UNIQUE(staff_id, product_type)
  )
`);

// Seed default salary config cho staff mới (nếu chưa có)
try {
  const staffList = db.prepare('SELECT id FROM sales_staff WHERE active = 1').all();
  const globalConfig = db.prepare(`
    SELECT salary_per_liter FROM sales_product_commission 
    WHERE product_type = 'all' AND active = 1 LIMIT 1
  `).get();
  const defaultSalary = globalConfig ? globalConfig.salary_per_liter : 1000;
  
  staffList.forEach(staff => {
    ['keg', 'pet', 'box'].forEach(type => {
      db.prepare('INSERT OR IGNORE INTO staff_salary_config (staff_id, product_type, salary_per_liter) VALUES (?, ?, ?)').run(staff.id, type, defaultSalary);
    });
  });
} catch (e) { /* ignore */ }

// Indexes
try {
  db.exec(`CREATE INDEX IF NOT EXISTS idx_staff_salary_config ON staff_salary_config(staff_id, product_type)`);
} catch (e) { /* ignore */ }

// ============================================================
// STAFF PRODUCT DISCOUNTS - Chiết khấu theo sản phẩm cho từng nhân viên
// ============================================================

// Bảng chiết khấu sản phẩm theo nhân viên
db.exec(`
  CREATE TABLE IF NOT EXISTS staff_product_discounts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    staff_id INTEGER NOT NULL,
    product_id INTEGER,
    product_type TEXT,
    discount_percent REAL NOT NULL,
    active INTEGER DEFAULT 1,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (staff_id) REFERENCES sales_staff(id) ON DELETE CASCADE,
    FOREIGN KEY (product_id) REFERENCES products(id) ON DELETE CASCADE,
    UNIQUE(staff_id, product_id)
  )
`);

// Bảng chiết khấu mặc định theo loại sản phẩm (khi không có discount riêng cho sản phẩm)
db.exec(`
  CREATE TABLE IF NOT EXISTS staff_type_discounts (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    staff_id INTEGER NOT NULL,
    product_type TEXT NOT NULL,
    discount_percent REAL NOT NULL,
    active INTEGER DEFAULT 1,
    created_at TEXT DEFAULT CURRENT_TIMESTAMP,
    updated_at TEXT DEFAULT CURRENT_TIMESTAMP,
    FOREIGN KEY (staff_id) REFERENCES sales_staff(id) ON DELETE CASCADE,
    UNIQUE(staff_id, product_type)
  )
`);

// Migration: Thêm cột sales_id vào sales nếu chưa có (để track nhân viên tạo đơn)
try {
  db.exec(`ALTER TABLE sales ADD COLUMN sales_id INTEGER`);
} catch (e) { /* already exists */ }

// Indexes cho staff discounts
try {
  db.exec(`CREATE INDEX IF NOT EXISTS idx_staff_discount_product ON staff_product_discounts(staff_id, product_id)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_staff_type_discount ON staff_type_discounts(staff_id, product_type)`);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_sales_staff ON sales(sales_id)`);
} catch (e) { /* ignore */ }

// Seed default type discount cho staff mới (nếu chưa có)
try {
  const staffList = db.prepare('SELECT id FROM sales_staff WHERE active = 1').all();
  staffList.forEach(staff => {
    const existing = db.prepare('SELECT COUNT(*) as c FROM staff_type_discounts WHERE staff_id = ?').get(staff.id);
    if (existing.c === 0) {
      // Mặc định chiết khấu 0% cho tất cả các loại
      ['keg', 'pet', 'box'].forEach(type => {
        db.prepare('INSERT OR IGNORE INTO staff_type_discounts (staff_id, product_type, discount_percent) VALUES (?, ?, 0)').run(staff.id, type);
      });
    }
  });
} catch (e) { /* ignore */ }

// ========== MIGRATION 042: QR ACCOUNTS POOL ==========
// Pool nhiều tài khoản VietQR, cho phép chọn thủ công trong POS
// Backward compat: settings table vẫn giữ các key qr_* làm fallback

try {
  db.exec(`
    CREATE TABLE IF NOT EXISTS qr_accounts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      label TEXT NOT NULL,
      bank_code TEXT NOT NULL,
      account_no TEXT NOT NULL,
      account_name TEXT NOT NULL,
      template TEXT DEFAULT 'compact2',
      default_content TEXT DEFAULT 'Thanh toan HD {invoice_id}',
      weight INTEGER DEFAULT 1,
      active INTEGER DEFAULT 1,
      sort_order INTEGER DEFAULT 0,
      created_at TEXT DEFAULT CURRENT_TIMESTAMP,
      updated_at TEXT DEFAULT CURRENT_TIMESTAMP
    )
  `);
  db.exec(`CREATE INDEX IF NOT EXISTS idx_qr_accounts_active_sort ON qr_accounts(active, sort_order, id)`);
} catch (e) {
  logger.log('[QR_ACCOUNTS] Migration note:', e.message);
}

// Auto-seed: nếu bảng rỗng và settings có qr_account_no → tạo 1 row mặc định
try {
  const count = db.prepare('SELECT COUNT(*) as c FROM qr_accounts').get();
  if (count.c === 0) {
    const legacyNo = db.prepare('SELECT value FROM settings WHERE key = ?').get('qr_account_no');
    if (legacyNo && legacyNo.value && legacyNo.value.trim()) {
      const get = (k, def) => {
        const r = db.prepare('SELECT value FROM settings WHERE key = ?').get(k);
        return r && r.value ? r.value : def;
      };
      const maxSort = db.prepare('SELECT COALESCE(MAX(sort_order), 0) as m FROM qr_accounts').get().m;
      db.prepare(`
        INSERT INTO qr_accounts (label, bank_code, account_no, account_name, template, default_content, weight, active, sort_order)
        VALUES (?, ?, ?, ?, ?, ?, 1, 1, ?)
      `).run(
        'Mặc định (import từ cài đặt cũ)',
        get('qr_bank_code', 'ICB'),
        legacyNo.value.trim(),
        get('qr_account_name', ''),
        get('qr_template', 'compact2'),
        get('qr_default_content', 'Thanh toan HD {invoice_id}'),
        maxSort + 1
      );
      logger.log('[QR_ACCOUNTS] Auto-seeded 1 default row from legacy settings');
    }
  }
} catch (e) {
  logger.log('[QR_ACCOUNTS] Seed note:', e.message);
}

