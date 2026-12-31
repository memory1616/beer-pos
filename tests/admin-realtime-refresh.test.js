/**
 * Realtime admin — regression test
 * ---------------------------------------------------------------
 * Bug: server phát `order:created` / `customer:updated`, realtime.js phát
 * `realtime:refetch`, nhưng Dashboard / Khách hàng / Sổ nợ không nghe event
 * này nên vẫn hiện dữ liệu cũ cho tới khi F5.
 *
 * Test chạy mã thật bằng `vm`, chặn fetch để quan sát request. Nếu một
 * trang không tự refetch khi nhận event thì test phải FAIL.
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

const ROOT = path.join(__dirname, '..');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

function createHarness() {
  const listeners = { window: {}, document: {} };
  const fetches = [];
  const nodes = new Map();

  function makeNode(id) {
    return {
      id,
      dataset: {},
      style: {},
      classList: { add() {}, remove() {}, toggle() {}, contains() { return false; } },
      value: '',
      checked: false,
      textContent: '',
      innerHTML: '',
      children: [],
      options: [],
      attributes: {},
      addEventListener() {},
      removeEventListener() {},
      appendChild(child) { this.children.push(child); return child; },
      setAttribute(k, v) { this.attributes[k] = v; },
      getAttribute(k) { return this.attributes[k] ?? null; },
      querySelector() { return null; },
      querySelectorAll() { return []; },
      closest() { return null; },
      scrollIntoView() {},
      focus() {},
      remove() {},
      insertAdjacentHTML() {},
      getBoundingClientRect() { return { top: 0, left: 0, width: 0, height: 0 }; },
    };
  }

  const document = {
    readyState: 'complete',
    hidden: false,
    cookie: '',
    documentElement: makeNode('html'),
    getElementById(id) {
      if (!nodes.has(id)) nodes.set(id, makeNode(id));
      return nodes.get(id);
    },
    querySelector() { return null; },
    querySelectorAll() { return []; },
    createElement(tag) { return makeNode('<' + tag + '>'); },
    addEventListener(type, fn) { (listeners.document[type] ||= []).push(fn); },
    removeEventListener() {},
    execCommand() {},
    body: makeNode('body'),
  };

  const serviceWorker = { addEventListener() {}, postMessage() {}, controller: null };

  const window = {
    console,
    URLSearchParams,
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval: () => {},
    requestAnimationFrame: (fn) => setTimeout(fn, 0),
    location: { href: 'https://example.test/page', pathname: '/page', search: '' },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    sessionStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    navigator: { serviceWorker, userAgent: 'node' },
    addEventListener(type, fn) { (listeners.window[type] ||= []).push(fn); },
    removeEventListener() {},
    dispatchEvent(evt) {
      (listeners.window[evt.type] || []).forEach((fn) => fn(evt));
      return true;
    },
    alert() {},
    confirm: () => false,
    prompt: () => null,
    open: () => null,
    matchMedia: () => ({ matches: false, addEventListener() {} }),
    CustomEvent: class CustomEvent {
      constructor(type, init = {}) { this.type = type; this.detail = init.detail; }
    },
    Event: class Event {
      constructor(type) { this.type = type; }
    },
    fetch(url, opts) {
      fetches.push(String(url));
      return Promise.resolve({
        ok: true,
        status: 200,
        json: () => Promise.resolve({ success: true, data: {}, overview: {}, customers: [], sales: [] }),
        text: () => Promise.resolve(''),
      });
    },
  };
  window.window = window;
  window.document = document;
  window.globalThis = window;

  const context = vm.createContext(window);
  return { window, document, listeners, fetches, context, nodes };
}

function runSource(ctx, file, source) {
  vm.runInContext(source, ctx, { filename: file });
}

function fireRealtimeRefetch(harness, entities) {
  harness.window.dispatchEvent(
    new harness.window.CustomEvent('realtime:refetch', { detail: { entities, ts: Date.now() } })
  );
}

function waitForFetch(harness, timeoutMs = 1500) {
  const start = Date.now();
  return new Promise((resolve) => {
    const timer = setInterval(() => {
      if (harness.fetches.length || Date.now() - start > timeoutMs) {
        clearInterval(timer);
        resolve(harness.fetches.slice());
      }
    }, 10);
  });
}

describe('Admin realtime refetch', () => {
  test('Dashboard gọi lại /dashboard/data khi nhận realtime:refetch', async () => {
    const h = createHarness();
    runSource(h.context, 'dashboard.js', read('public/js/dashboard.js'));
    const before = h.fetches.length;
    fireRealtimeRefetch(h, ['orders', 'dashboard', 'sales']);
    const urls = await waitForFetch(h);
    expect(urls.slice(before).some((u) => u.startsWith('/dashboard/data'))).toBe(true);
  });

  test('Khách hàng gọi lại /customers/data khi nhận realtime:refetch', async () => {
    const h = createHarness();
    runSource(h.context, 'customers.js', read('public/js/customers.js'));
    const before = h.fetches.length;
    fireRealtimeRefetch(h, ['customers', 'orders']);
    const urls = await waitForFetch(h);
    expect(urls.slice(before).some((u) => u.startsWith('/customers/data'))).toBe(true);
  });

  test('Sổ nợ tự refresh overview khi nhận realtime:refetch', async () => {
    const h = createHarness();
    h.window.setInterval = (fn) => { fn(); return 0; };
    runSource(h.context, 'debts.js', read('public/js/debts.js'));
    const before = h.fetches.length;
    fireRealtimeRefetch(h, ['orders', 'customers']);
    const urls = await waitForFetch(h);
    expect(urls.slice(before).some((u) => u.includes('/debt-ledger'))).toBe(true);
  });
});
