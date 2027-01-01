const express = require('express');
const router = express.Router();
const db = require('../database');
const logger = require('../src/utils/logger');
const fs = require('fs');
const path = require('path');
const PreOrderSQL = require('../src/services/PreOrderSQL');
const { injectIconSprite } = require('../src/utils/iconSprite');

const DISTRIBUTOR_NAME = process.env.DISTRIBUTOR_NAME || 'Bia Tuoi Gia Huy';

// GET /delivery — HTML page with server-side JSON injection
router.get('/', (req, res) => {
  // Ngày LỊCH THỰC (giờ VN) — đơn tạo sau 19:00 vẫn hiện trong danh sách
  // giao hàng của hôm nay (dùng `sales.date` đã lùi sang ngày nghiệp vụ mai).
  const today = db.getVietnamDateStr();
  const templatePath = path.join(__dirname, '..', 'views', 'delivery.html');
  fs.readFile(templatePath, 'utf8', (err, html) => {
    if (err) return res.status(500).send('Template not found');

    try {
      // Lấy đơn hàng hôm nay - không cần khách có GPS
      const deliveries = db.prepare(`
        SELECT c.id, c.name, c.phone, c.lat, c.lng, s.id as sale_id, s.date, s.total
        FROM sales s
        JOIN customers c ON c.id = s.customer_id
        WHERE s.archived = 0 
          AND s.deleted = 0
          AND s.type = 'sale'
          AND ${PreOrderSQL.DELIVERY_DATE_EXPR} = ?
          AND c.archived = 0
        ORDER BY s.date DESC
      `).all(today);

      // Map dữ liệu - thêm flag hasGPS
      const customers = deliveries.map(d => ({
        id: d.id,
        name: d.name,
        phone: d.phone,
        lat: d.lat,
        lng: d.lng,
        sale_id: d.sale_id,
        date: d.date,
        total: d.total,
        hasGPS: !!(d.lat && d.lng)
      }));

      const settings = {};
      db.prepare("SELECT `key`, value FROM settings WHERE `key` IN ('delivery_cost_per_km','delivery_base_cost','distributor_lat','distributor_lng')").all().forEach(s => { settings[s.key] = s.value; });
      const numSettings = {
        delivery_cost_per_km: parseFloat(settings.delivery_cost_per_km) || 3000,
        delivery_base_cost: parseFloat(settings.delivery_base_cost) || 0,
        distributor_lat: parseFloat(settings.distributor_lat) || 10.7679,
        distributor_lng: parseFloat(settings.distributor_lng) || 106.6893,
      };
      const dataJson = JSON.stringify({
        customers,
        settings: numSettings,
        todayCount: customers.length,
        today: today,
        distributorName: DISTRIBUTOR_NAME
      });
      html = html.replace('{{DELIVERY_DATA}}', dataJson);
      // Route này đọc template thủ công rồi `res.send(html)` → KHÔNG đi qua
      // `res.sendFile` của server.js → phải tự nhúng sprite inline,
      // nếu không các icon `<use href="#i-...">` sẽ không hiện.
      html = injectIconSprite(html);
      res.type('text/html').send(html);
    } catch (e) {
      logger.error('Delivery page error:', e);
      res.status(500).send('Error loading delivery data');
    }
  });
});

module.exports = router;
