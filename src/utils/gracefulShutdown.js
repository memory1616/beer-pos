/**
 * Graceful shutdown dùng chung cho server BeerPOS.
 *
 * PM2 / systemd gửi SIGTERM khi restart/deploy. Không xử lý → tiến trình bị cắt
 * giữa request ghi (dữ liệu nửa vời, socket treo). Module này tách khỏi
 * `server.js` để test được mà không phải khởi động cả server.
 *
 * Thứ tự đóng: ngừng nhận request → đóng socket.io → chờ request đang chạy
 * (tối đa `timeoutMs`) → đóng DB → thoát.
 */

/**
 * @param {object} deps
 * @param {import('http').Server} deps.server   HTTP server đang chạy
 * @param {object} [deps.socketServer]           có `getIO()`
 * @param {object} [deps.db]                     có `close()`
 * @param {object} [deps.logger]                 có info/warn/error
 * @param {number} [deps.timeoutMs=10000]
 * @param {(code:number)=>void} [deps.exit]      mặc định process.exit
 * @returns {(signal:string)=>void}              hàm shutdown (idempotent)
 */
function createShutdownHandler({
  server,
  socketServer,
  db,
  logger = console,
  timeoutMs = 10000,
  exit = (code) => process.exit(code),
}) {
  let shuttingDown = false;

  return function shutdown(signal) {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info(`[SHUTDOWN] Nhận ${signal} — bắt đầu đóng an toàn`);

    const forceExit = setTimeout(() => {
      logger.warn('[SHUTDOWN] Quá thời gian — buộc thoát');
      exit(1);
    }, timeoutMs);
    if (typeof forceExit.unref === 'function') forceExit.unref();

    server.close(() => {
      logger.info('[SHUTDOWN] HTTP server đã đóng');
      try {
        const io = socketServer && socketServer.getIO && socketServer.getIO();
        if (io) io.close();
      } catch (e) {
        logger.warn('[SHUTDOWN] Đóng socket.io lỗi', { error: e.message });
      }
      try {
        if (db) db.close();
        logger.info('[SHUTDOWN] DB đã đóng');
      } catch (e) {
        logger.warn('[SHUTDOWN] Đóng DB lỗi', { error: e.message });
      }
      clearTimeout(forceExit);
      logger.info('[SHUTDOWN] Hoàn tất');
      exit(0);
    });
  };
}

module.exports = { createShutdownHandler };
