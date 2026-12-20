const express = require('express');
const db = require('../../database');
const logger = require('../../src/utils/logger');
const NotificationJobService = require('../../src/services/notify/NotificationJobService');
const LocationShare = require('../../src/services/notify/CustomerLocationShareService');
const { PLATFORMS } = require('../../src/services/debt/constants');
const { requireApiAdmin } = require('../../middleware/api-gate');
const ProviderFactory = require('../../src/services/notify/provider');

const router = express.Router();

function findCustomerGroupForLocation(customerId) {
  const rows = db
    .prepare(
      `SELECT id, group_id AS groupId, group_name AS groupName, status, mapping_id AS mappingId
         FROM debt_customer_groups
        WHERE customer_id = ? AND platform = ? AND status = 'active'
        ORDER BY id ASC`
    )
    .all(customerId, PLATFORMS.ZALO_PERSONAL);

  if (rows.length !== 1 || !String(rows[0].groupId || '').trim()) return null;
  return rows[0];
}

router.post('/:id/share-location-zalo', requireApiAdmin, (req, res) => {
  const customerId = Number.parseInt(req.params.id, 10);
  if (!Number.isFinite(customerId) || customerId <= 0) {
    return res.status(400).json({ success: false, error: 'ID không hợp lệ', code: 'INVALID_ID' });
  }

  const customer = db
    .prepare('SELECT id, name, phone, address, lat, lng FROM customers WHERE id = ?')
    .get(customerId);
  if (!customer) {
    return res.status(404).json({ success: false, error: 'Không tìm thấy khách hàng', code: 'CUSTOMER_NOT_FOUND' });
  }

  const location = LocationShare.validateLocation({ lat: customer.lat, lng: customer.lng });
  if (!location.valid) {
    return res.status(422).json({ success: false, error: 'Vị trí khách không hợp lệ', code: 'INVALID_LOCATION' });
  }

  const group = findCustomerGroupForLocation(customerId);
  if (!group) {
    return res.status(409).json({
      success: false,
      error: 'Khách chưa có hoặc có nhiều liên kết Zalo active — cần kiểm tra mapping',
      code: 'NO_ZALO_MAPPING'
    });
  }

  // Khoá ỔN ĐỊNH theo khách + nhóm: bấm lại nút ở thời điểm khác nhau không
  // được tạo thêm job trùng cho cùng một yêu cầu chia sẻ vị trí.
  const shareId = `location_share:cust:${customerId}:grp:${String(group.groupId).trim()}`;
  const content = LocationShare.buildLocationMessage({
    name: customer.name,
    address: customer.address,
    lat: location.lat,
    lng: location.lng
  });

  const enqueued = NotificationJobService.enqueueJob({
    customerId,
    customerName: customer.name,
    transactionId: shareId,
    eventType: NotificationJobService.JOB_EVENT_TYPES.LOCATION_SHARE,
    provider: ProviderFactory.getProviderName(),
    content,
    source: 'CUSTOMER_LOCATION_SHARE'
  });

  if (!enqueued.success) {
    logger.error('[LOCATION_SHARE] Enqueue failed', {
      customerId,
      error: enqueued.error
    });
    return res.status(500).json({ success: false, error: 'Không đưa tin nhắn vào hàng đợi', code: 'ENQUEUE_FAILED' });
  }

  return res.json({
    success: true,
    queued: true,
    jobId: enqueued.jobId,
    status: enqueued.status,
    delivered: false
  });
});

module.exports = router;
