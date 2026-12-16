'use strict';

/**
 * Cảnh báo vận hành không đi qua Zalo OA.
 * Zalo đang dùng là Zalo cá nhân (BeerZaloHub), mỗi tin gắn với một khách.
 * Chưa có nhóm riêng để nhận cảnh báo máy chủ, nên script này không gửi đi đâu.
 */
const text = process.argv.slice(2).join(' ').trim();
if (!text) process.exit(0);
console.error('Khong gui Zalo OA. Chua co nhom Zalo ca nhan de nhan canh bao van hanh.');
process.exit(1);
