/**
 * ============================================================
 * BeerPOS — Emoji → Icon mapping (single source of truth)
 * ============================================================
 * Dùng chung cho script transform (Node) và runtime (browser).
 * Key = emoji, value = tên symbol trong /public/icons/sprite.svg
 * ============================================================ */
(function (root) {
  'use strict';

  root.ICON_MAP = {
    // ── Tra cứu / tìm kiếm ──
    '\u{1F50D}': 'i-search',
    '\u{1F50E}': 'i-search',

    // ── Hành động chung ──
    '\u{1F504}': 'i-refresh',
    '\u{1F501}': 'i-repeat',
    '\u{270F}': 'i-edit',
    '\u{1F5D1}': 'i-trash',
    '\u{1F4BE}': 'i-save',
    '\u{2795}': 'i-plus',
    '\u{1F517}': 'i-link',
    '\u{1F4E5}': 'i-download',
    '\u{1F4E4}': 'i-upload',
    '\u{1F4E8}': 'i-send',
    '\u{2709}': 'i-mail',
    '\u{1F4CB}': 'i-clipboard',
    '\u{1F4CC}': 'i-clipboard-check',
    '\u{1F4DD}': 'i-edit',
    '\u{1F50C}': 'i-plug',
    '\u{1F512}': 'i-lock',
    '\u{1F513}': 'i-unlock',
    '\u{1F510}': 'i-key',
    '\u{1F511}': 'i-key',
    '\u{1F6AB}': 'i-ban',
    '\u{1F6AA}': 'i-logout',
    '\u{1F5A8}': 'i-print',
    '\u{1F4F8}': 'i-camera',
    '\u{1F3AF}': 'i-target',
    '\u{1F9F9}': 'i-broom',
    '\u{1F527}': 'i-tool',
    '\u{1F6E0}': 'i-tool',
    '\u{267B}': 'i-recycle',
    '\u{2699}': 'i-settings',
    '\u{2728}': 'i-sparkle',
    '\u{1F39B}': 'i-sparkle',
    '\u{2B50}': 'i-star',
    '\u{1F525}': 'i-fire',
    '\u{26A1}': 'i-bolt',
    '\u{1F4A1}': 'i-bulb',
    '\u{1F389}': 'i-sparkle',
    '\u{1F381}': 'i-gift',
    '\u{270B}': 'i-hand',
    '\u{1F3C6}': 'i-trophy',
    '\u{1F947}': 'i-medal',
    '\u{1F948}': 'i-medal',
    '\u{1F949}': 'i-medal',
    '\u{1F451}': 'i-crown',
    '\u{1F9F4}': 'i-flask',
    '\u{1F9EA}': 'i-flask',
    '\u{1F9E0}': 'i-brain',
    '\u{1FA7A}': 'i-medkit',
    '\u{1F48A}': 'i-pill',
    '\u{1F393}': 'i-graduation',
    '\u{1F3AE}': 'i-game',
    '\u{1F3CB}': 'i-dumbbell',
    '\u{1F484}': 'i-lipstick',
    '\u{1F355}': 'i-pizza',
    '\u{2615}': 'i-coffee',
    '\u{1F35C}': 'i-noodles',
    '\u{1F4DC}': 'i-scroll',
    '\u{1F4ED}': 'i-inbox',
    '\u{1F4EE}': 'i-postbox',
    '\u{1F4B9}': 'i-expense',
    '\u{1F4B8}': 'i-trend-down',

    // ── Trạng thái ──
    '\u{2705}': 'i-check-circle',
    '\u{274C}': 'i-x-circle',
    '\u{26A0}': 'i-alert',
    '\u{2717}': 'i-close',
    '\u{2715}': 'i-close',
    '\u{23F3}': 'i-hourglass',
    '\u{23F0}': 'i-clock-alert',
    '\u{23F1}': 'i-clock',
    '\u{1F7E1}': 'i-dot-yellow',
    '\u{1F7E2}': 'i-dot-green',
    '\u{1F534}': 'i-dot-red',
    '\u{26AB}': 'i-dot-black',
    '\u{1F976}': 'i-cold',
    '\u{2744}': 'i-ice',
    '\u{2601}': 'i-cloud',
    '\u{1F319}': 'i-moon',
    '\u{1F6F0}': 'i-satellite',
    '\u{1F5A5}': 'i-monitor',
    '\u{1F634}': 'i-sleep',
    '\u{1F195}': 'i-new',
    '\u{1F51A}': 'i-logout',

    // ── Sản phẩm / kho ──
    '\u{1F4E6}': 'i-box',
    '\u{1F9CA}': 'i-ice',
    '\u{1F964}': 'i-cup',
    '\u{1F37A}': 'i-beer',
    '\u{1F376}': 'i-bottle',
    '\u{1F6D2}': 'i-cart',
    '\u{1F3EA}': 'i-store',
    '\u{1F3ED}': 'i-factory',
    '\u{1F9FA}': 'i-basket',

    // ── Nhân sự / khách ──
    '\u{1F464}': 'i-user',
    '\u{1F465}': 'i-users',
    '\u{1F454}': 'i-briefcase',
    '\u{1F477}': 'i-helmet',
    '\u{1F4F1}': 'i-phone',
    '\u{1F4DE}': 'i-phone',
    '\u{1F441}': 'i-eye',
    '\u{1F3E0}': 'i-home',

    // ── Giao hàng / vị trí ──
    '\u{1F69A}': 'i-truck',
    '\u{1F695}': 'i-vehicle',
    '\u{1F697}': 'i-vehicle',
    '\u{1F6F5}': 'i-scooter',
    '\u{1F4CD}': 'i-pin',
    '\u{1F5FA}': 'i-map',
    '\u{1F68C}': 'i-bus',
    '\u{26FD}': 'i-fuel',
    '\u{2708}': 'i-plane',

    // ── Tài chính ──
    '\u{1F4B0}': 'i-money',
    '\u{1F4B5}': 'i-money',
    '\u{1F4B3}': 'i-card',
    '\u{1F3E6}': 'i-bank',
    '\u{1F9FE}': 'i-receipt',
    '\u{1F4B4}': 'i-wallet',
    '\u{1F4D2}': 'i-ledger',
    '\u{1F4DA}': 'i-book',

    // ── Báo cáo / dữ liệu ──
    '\u{1F4CA}': 'i-chart',
    '\u{1F4C8}': 'i-trend-up',
    '\u{1F4C9}': 'i-trend-down',
    '\u{1F4C5}': 'i-calendar',
    '\u{1F4C4}': 'i-document',
    '\u{1F516}': 'i-bookmark',
    '\u{1F3F7}': 'i-tag',

    // ── Thông báo ──
    '\u{1F514}': 'i-bell',
    '\u{1F4AC}': 'i-chat',
    '\u{1F4E2}': 'i-megaphone',
    '\u{1F558}': 'i-clock',

    // ── Khác ──
    '\u{1F33F}': 'i-leaf',
    '\u{1F6E2}': 'i-fuel',
    '\u{1F3D7}': 'i-build',
    '\u{1F50B}': 'i-battery',
    '\u{1F680}': 'i-rocket',
    '\u{1F9F3}': 'i-flag',

    // ── Ký hiệu còn sót ──
    '\u{1F522}': 'i-calculator', // 🔢
    '\u{1F550}': 'i-clock',      // 🕐
    '\u{2139}': 'i-info',        // ℹ️
    '\u{2B06}': 'i-arrow-up',    // ⬆️
    '\u{1F3AC}': 'i-film'        // 🎬
  };
})(typeof window !== 'undefined' ? window : globalThis);
