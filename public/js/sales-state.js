/* Bán hàng. Nạp đúng thứ tự: sales-state.js, sales-core.js, sales-invoice.js, sales-edit.js, sales-pos.js, sales-checkout.js, sales-kegs.js, sales.js. Biến dùng chung là var vì các thẻ script cổ điển không chia sẻ let/const. */
var products = [];

var customers = [];

var priceMap = {};

var editingSaleId = null;

var kegEditSaleId = null;  // Sale ID đang thao tác vỏ

var kegSubmitting = false; // Guard: prevent double click submit

var saleState = {
  customerId: null,
  items: [],  // [{productId, qty, price}]
  newShopEligible: false,
  newShopCreatedDay: null,
  promotionEnabled: true,
  promoSettings: null,  // Cài đặt khuyến mãi từ server
  newShopSummary: null,  // Tổng sản lượng + lít tặng trong tháng mở quán (từ API)
  isInNewShopPeriod: false,  // Khách đang trong thời gian quán mới
  canReceiveReward: false,  // Có thể nhận thưởng tháng
  qrConfig: null,  // Cài đặt QR fallback từ server
  qrAccountsCache: [],  // Danh sách QR account active
  currentInvoiceQR: null,  // QR đang chọn cho hoá đơn hiện tại
  driverUsername: null,  // Tài xế được gán đơn (Admin chọn)
  preorderDate: null,  // Ngày giao của đơn đặt trước (YYYY-MM-DD, null = giao ngay)
  driversCache: null  // Danh sách tài xế (lazy-load 1 lần)
};

var _productById = new Map();

var _productBySlug = new Map();

var _customerById = new Map();

var _LOW_STOCK_THRESHOLD = 30;

var saleHistoryPage = 1;

var saleHistoryYear = null;

var saleHistoryMonth = null;

var saleHistoryTotalPages = 1;

var saleHistoryOnlyToday = true;

var _editModalState = null;

var _giftQuoteToken = 0;

var _volumePromoCache = {};

var _volumePromoCacheTime = 0;

var _volumePromoCacheTTL = 60000; // 1 phút

var _volumeSnapshotCache = {};

var _newShopSummaryCache = {};

var _newShopSummaryCacheTime = 0;

var _newShopSummaryCacheTTL = 60000; // 1 phút
