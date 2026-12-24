// ============================================================
// Beer POS Pro — Theme Manager v3.0
// ============================================================
// Mac dinh: AUTO theo gio
//   06:00–18:00 -> light, ngoai khung gio -> dark
// Khi nguoi dung bam chuyen theme thu cong:
//   lua chon do DUOC GIU toi moc gio ke tiep (06:00 hoac 18:00),
//   den moc gio do se tu quay ve AUTO theo gio.
// Override het han duoc luu o localStorage 'theme-expires-at'.
// Luu y: override cu khong co 'theme-expires-at' (ban truoc) bi coi
// nhu da het han -> he thong tro ve AUTO o lan tai trang tiep theo.
// ============================================================
(function () {
  'use strict';

  var STORAGE_KEY = 'theme';
  var EXPIRES_KEY = 'theme-expires-at';
  var LIGHT_START_HOUR = 6;
  var DARK_START_HOUR = 18;

  // ── Storage an toan (localStorage co the bi chan) ─────────────
  function storageGet(key) {
    try { return localStorage.getItem(key); } catch (e) { return null; }
  }
  function storageSet(key, value) {
    try { localStorage.setItem(key, value); } catch (e) { /* bo qua */ }
  }
  function storageRemove(key) {
    try { localStorage.removeItem(key); } catch (e) { /* bo qua */ }
  }

  // ── Theme theo gio hien tai ───────────────────────────────────
  function getTimeTheme(now) {
    now = now || new Date();
    var hour = now.getHours();
    return (hour >= LIGHT_START_HOUR && hour < DARK_START_HOUR) ? 'light' : 'dark';
  }

  // ── Moc gio ke tiep (06:00 hoac 18:00) sau thoi diem now ───────
  function getNextBoundary(now) {
    now = now || new Date();
    var boundary = new Date(now.getFullYear(), now.getMonth(), now.getDate(), LIGHT_START_HOUR, 0, 0, 0);
    if (now < boundary) return boundary;
    boundary.setHours(DARK_START_HOUR, 0, 0, 0);
    if (now < boundary) return boundary;
    boundary.setDate(boundary.getDate() + 1);
    boundary.setHours(LIGHT_START_HOUR, 0, 0, 0);
    return boundary;
  }

  // ── Override thu cong con hieu luc (chua toi moc gio ke tiep) ─
  function getSavedOverride(now) {
    now = now || new Date();
    var saved = storageGet(STORAGE_KEY);
    if (saved !== 'light' && saved !== 'dark') return null;
    var expiresAt = parseInt(storageGet(EXPIRES_KEY) || '0', 10);
    if (!expiresAt || expiresAt <= now.getTime()) {
      // Da het han (hoac override cu khong co han) -> xoa, tro ve AUTO
      storageRemove(STORAGE_KEY);
      storageRemove(EXPIRES_KEY);
      return null;
    }
    return saved;
  }

  // ── Phan giai theme cuoi cung: override con han > AUTO theo gio
  function resolveTheme(now) {
    return getSavedOverride(now) || getTimeTheme(now);
  }

  // ── Core: apply theme len DOM ─────────────────────────────────
  function apply(theme) {
    var html = document.documentElement;
    html.setAttribute('data-theme', theme);
    html.classList.remove('light', 'dark');
    html.classList.add(theme);
  }

  // ── Core: update icon tren toggle button ──────────────────────
  function updateIcon(theme) {
    var btn = document.getElementById('themeToggle');
    if (!btn) return;
    var sun = document.getElementById('themeToggleSun');
    var moon = document.getElementById('themeToggleMoon');
    if (theme === 'dark') {
      btn.title = 'Che do sang';
      if (sun) sun.style.display = 'none';
      if (moon) moon.style.display = '';
    } else {
      btn.title = 'Che do toi';
      if (sun) sun.style.display = '';
      if (moon) moon.style.display = 'none';
    }
  }

  // ── Checker: ap dung lai theme dung logic (override/AUTO) ─────
  var boundaryTimer = null;

  function check() {
    var theme = resolveTheme();
    if (document.documentElement.getAttribute('data-theme') !== theme) {
      apply(theme);
      updateIcon(theme);
    }
    scheduleBoundary();
  }

  // Hen gio dung tai moc 06:00/18:00 ke tiep de tu doi theme,
  // ke ca khi tab van mo va khong tuong tac.
  function scheduleBoundary() {
    if (boundaryTimer) clearTimeout(boundaryTimer);
    var delay = getNextBoundary().getTime() - Date.now() + 100;
    if (delay < 100) delay = 100;
    boundaryTimer = setTimeout(check, delay);
  }

  // ── Sync icon khi DOM ready ───────────────────────────────────
  document.addEventListener('DOMContentLoaded', function () {
    updateIcon(document.documentElement.getAttribute('data-theme') || getTimeTheme());
  });

  // ── Bo hen gio & cac diem kiem tra phu ────────────────────────
  // Poll dinh ky phong tru truong hop may ngu hoac dong ho he thong doi.
  setInterval(check, 30000);
  document.addEventListener('visibilitychange', function () {
    if (!document.hidden) check();
  });
  window.addEventListener('focus', check);
  // Dong bo khi tab khac doi theme (vd. bam toggle o cua so khac)
  window.addEventListener('storage', function (e) {
    if (e.key === STORAGE_KEY || e.key === EXPIRES_KEY) check();
  });

  // ── PUBLIC: khoi tao — goi TRUOC body render (trong <head>) ────
  function init() {
    var theme = resolveTheme();
    apply(theme);
    updateIcon(theme);
    scheduleBoundary();
  }

  // ── PUBLIC: toggle ─────────────────────────────────────────────
  function toggle() {
    var current = document.documentElement.getAttribute('data-theme') || getTimeTheme();
    setTheme(current === 'dark' ? 'light' : 'dark');
  }

  // ── PUBLIC: set theme thu cong (giu toi moc gio ke tiep) ───────
  function setTheme(theme) {
    if (theme !== 'light' && theme !== 'dark') theme = 'dark';
    storageSet(STORAGE_KEY, theme);
    storageSet(EXPIRES_KEY, String(getNextBoundary().getTime()));
    apply(theme);
    updateIcon(theme);
    scheduleBoundary();
  }

  // ── PUBLIC: lay theme hien tai ─────────────────────────────────
  function getTheme() {
    return document.documentElement.getAttribute('data-theme') || getTimeTheme();
  }

  // ── PUBLIC: xoa override, ve AUTO theo gio ngay lap tuc ───────
  function resetToAuto() {
    storageRemove(STORAGE_KEY);
    storageRemove(EXPIRES_KEY);
    var theme = resolveTheme();
    apply(theme);
    updateIcon(theme);
    scheduleBoundary();
  }

  // ── Expose globally ─────────────────────────────────────────────
  window.__darkMode = {
    init: init,
    cycle: toggle,
    set: setTheme,
    get: getTheme,
    reset: resetToAuto,
    updateIcon: updateIcon,
    getTimeTheme: getTimeTheme,
    getNextBoundary: getNextBoundary,
    resolveTheme: resolveTheme,
  };

  // Auto-init ngay (ho tro inline script goi truoc <body>)
  init();
})();
