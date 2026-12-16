/**
 * BeerPOS Service Layer
 *
 * Service Layer chứa business logic, tách biệt khỏi routes.
 * Các service được thiết kế để:
 * 1. Tái sử dụng logic giữa nhiều routes
 * 2. Dễ test và maintain
 * 3. Cache data ở memory để tránh query DB nhiều lần
 *
 * CÁCH DÙNG:
 * const { SaleService, DebtService, PromotionService, InventoryService, AnalyticsService } = require('./src/services');
 */

// B6: Lock timezone = Asia/Ho_Chi_Minh cho toàn bộ service.
//     Đảm bảo logic tính tháng/năm nhất quán ngay cả khi file này được
//     require từ script ngoài server.js (backfill, test).
//     Nếu server đã set TZ rồi thì set lại không sao (idempotent).
if (!process.env.TZ) {
  process.env.TZ = 'Asia/Ho_Chi_Minh';
}

const SaleService = require('./SaleService');
const InventoryService = require('./InventoryService');
const DebtService = require('./DebtService');
const PromotionService = require('./PromotionService');
const AnalyticsService = require('./AnalyticsService');

module.exports = {
  SaleService: new SaleService(),
  InventoryService: new InventoryService(),
  DebtService: new DebtService(),
  PromotionService: new PromotionService(),
  AnalyticsService: new AnalyticsService()
};
