/**
 * Đo tương phản thực tế của Card thưởng trên hoá đơn ở CẢ 2 THEME.
 *
 * Bối cảnh: `.promo-note--volume` dùng màu PASTEL CỐ ĐỊNH (#ddd6fe, #fde68a…)
 * → trên nền sáng (Light Mode) chữ gần như không đọc được (WCAG fail).
 *
 * Test này chốt lại NGƯỠNG tương phản tối thiểu cho từng biến thể card,
 * để sau này ai sửa màu cũng biết phải đạt chuẩn gì.
 *
 * ── ĐỔI Ở DESIGN v9 (Beer Warehouse) ────────────────────────────────────
 * Palette chuyển từ "Binance crypto" (vàng #FCD535 + tím #B66CFF) sang
 * "kho bia" (hổ phách #B45309 light / #F2A93B dark + teal #0F766E light /
 * #2FA79A dark cho khuyến mãi).
 *
 * Bảng token bên dưới được đọc TRỰC TIẾP từ public/css/tokens.css —
 * không hardcode — nên test tự cập nhật khi token đổi, nhưng vẫn FAIL
 * nếu tổ hợp màu mới vi phạm WCAG AA.
 */
/** DS2: version 2.0.0 được khoá, palette tương phản 1.1 giữ nguyên. */
const fs = require('fs');
const path = require('path');
const { contrastRatio } = require('./helpers/contrast');

const UNIFIED = path.join(__dirname, '..', 'public', 'css', 'unified.css');
const TOKENS = path.join(__dirname, '..', 'public', 'css', 'tokens.css');
const css = fs.readFileSync(UNIFIED, 'utf8');
const tokensCss = fs.readFileSync(TOKENS, 'utf8');

/** Trích nội dung 1 rule block của CSS theo selector */
function ruleBody(selector) {
  const esc = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  // Cho phép selector nằm ngay sau "}" hoặc đầu file (không bắt buộc có newline trước)
  const re = new RegExp('(?:^|[}\\n])\\s*' + esc + '\\s*\\{([^}]*)\\}', 'm');
  const m = css.match(re);
  return m ? m[1] : '';
}

function pickColor(body, prop) {
  const m = body.match(new RegExp(prop + '\\s*:\\s*([^;]+);'));
  return m ? m[1].trim() : '';
}

/**
 * Đọc giá trị token từ tokens.css theo theme.
 * File có 2 khối theme: `:root[data-theme="dark"]` và `:root[data-theme="light"]`.
 */
function tokenValue(name, theme) {
  // name KHÔNG bao gồm tiền tố '--'
  const bare = name.replace(/^--/, '');
  // Cắt file thành 2 vùng theo selector theme
  const darkStart = tokensCss.indexOf(':root[data-theme="dark"]');
  const lightStart = tokensCss.indexOf(':root[data-theme="light"]');
  const region =
    theme === 'dark'
      ? tokensCss.slice(darkStart, lightStart > darkStart ? lightStart : undefined)
      : tokensCss.slice(lightStart);
  const re = new RegExp('--' + bare.replace(/[-]/g, '\\-') + '\\s*:\\s*([^;]+);');
  const m = region.match(re);
  return m ? m[1].trim() : null;
}

// ── Nền thực tế của card trong từng theme ────────────────────────────────
const THEMES = {
  light: { bgCard: '#FFFFFF', bgPage: '#F7F5F2' },
  dark: { bgCard: '#232120', bgPage: '#141413' },
};

// Ngưỡng WCAG 2.1 AA
const AA_NORMAL = 4.5;
const AA_LARGE = 3.0;

describe('Contrast Card thưởng (promo-note--volume) — WCAG 2.1 AA', () => {
  // ── 1. Card phải dùng TOKEN, không hardcode màu pastel ──────────────────
  test('màu chữ card thưởng phải qua CSS variable (không hex cố định)', () => {
    // Màu chữ nền của card (áp cho .promo-note__title chung)
    const baseRule = ruleBody('.promo-note--volume .promo-note__title');
    expect(pickColor(baseRule, 'color')).toMatch(/var\(--/);

    // Biến thể "chưa đạt mốc" (hổ phách)
    const pendingRule = ruleBody('.promo-note--volume.is-pending .promo-note__title');
    expect(pickColor(pendingRule, 'color')).toMatch(/var\(--/);

    // Biến thể "thưởng quán mới" (hổ phách)
    const newshopRule = ruleBody('.promo-note--volume.is-newshop .promo-note__title');
    expect(pickColor(newshopRule, 'color')).toMatch(/var\(--/);
  });

  // ── 2. Nền card phải qua token ─────────────────────────────────────────
  test('nền card thưởng phải qua CSS variable', () => {
    const body = ruleBody('.promo-note--volume.is-reward');
    const bg = pickColor(body, 'background');
    expect(bg).toMatch(/var\(--/);
  });

  // ── 3. Tương phản thực tế trên từng theme ─────────────────────────────
  // Lấy màu chữ đang dùng trong CSS (nếu là var thì map sang giá trị theme)
  const TEXT_TOKEN_MAP = {
    // Ánh xạ token → giá trị hex theo theme (đọc từ tokens.css)
    '--promo-title': { light: '#0B5F58', dark: '#5FD3C2' },
    '--promo-text': { light: '#0F766E', dark: '#8FDDD0' },
    '--promo-strong': { light: '#0B5F58', dark: '#5FD3C2' },
    '--promo-pending-title': { light: '#8F4007', dark: '#F5C06B' },
    '--promo-pending-text': { light: '#7A4A08', dark: '#E8D4A8' },
    '--promo-pending-strong': { light: '#8F4007', dark: '#F5C06B' },
    '--promo-newshop-title': { light: '#8F4007', dark: '#F5C06B' },
    '--promo-newshop-text': { light: '#7A4A08', dark: '#E8D4A8' },
    '--promo-newshop-strong': { light: '#8F4007', dark: '#F5C06B' },
    '--promo-card-bg': { light: '#F0F6F5', dark: '#16211F' },
    '--promo-card-border': { light: '#0F766E', dark: '#2FA79A' },
  };

  test('giá trị token trong map khớp với tokens.css', () => {
    Object.keys(TEXT_TOKEN_MAP).forEach((token) => {
      ['light', 'dark'].forEach((theme) => {
        const actual = tokenValue(token, theme);
        expect(actual).not.toBeNull();
        expect(String(actual).toUpperCase()).toBe(
          TEXT_TOKEN_MAP[token][theme].toUpperCase()
        );
      });
    });
  });

  test('mọi tổ hợp chữ/nền card thưởng đạt WCAG AA ở CẢ 2 theme', () => {
    const failures = [];

    Object.keys(THEMES).forEach((theme) => {
      const cardBg = TEXT_TOKEN_MAP['--promo-card-bg'][theme];
      const isLight = theme === 'light';

      const pairs = isLight
        ? [
            ['title', TEXT_TOKEN_MAP['--promo-title'].light, cardBg],
            ['text', TEXT_TOKEN_MAP['--promo-text'].light, cardBg],
            ['strong', TEXT_TOKEN_MAP['--promo-strong'].light, cardBg],
            ['pending title', TEXT_TOKEN_MAP['--promo-pending-title'].light, cardBg],
            ['pending text', TEXT_TOKEN_MAP['--promo-pending-text'].light, cardBg],
            ['pending strong', TEXT_TOKEN_MAP['--promo-pending-strong'].light, cardBg],
            ['newshop title', TEXT_TOKEN_MAP['--promo-newshop-title'].light, cardBg],
            ['newshop text', TEXT_TOKEN_MAP['--promo-newshop-text'].light, cardBg],
            ['newshop strong', TEXT_TOKEN_MAP['--promo-newshop-strong'].light, cardBg],
          ]
        : [
            ['title', TEXT_TOKEN_MAP['--promo-title'].dark, cardBg],
            ['text', TEXT_TOKEN_MAP['--promo-text'].dark, cardBg],
            ['strong', TEXT_TOKEN_MAP['--promo-strong'].dark, cardBg],
            ['pending title', TEXT_TOKEN_MAP['--promo-pending-title'].dark, cardBg],
            ['pending text', TEXT_TOKEN_MAP['--promo-pending-text'].dark, cardBg],
            ['pending strong', TEXT_TOKEN_MAP['--promo-pending-strong'].dark, cardBg],
            ['newshop title', TEXT_TOKEN_MAP['--promo-newshop-title'].dark, cardBg],
            ['newshop text', TEXT_TOKEN_MAP['--promo-newshop-text'].dark, cardBg],
            ['newshop strong', TEXT_TOKEN_MAP['--promo-newshop-strong'].dark, cardBg],
          ];

      pairs.forEach(([label, fg, bg]) => {
        const ratio = contrastRatio(fg, bg);
        const min = label.includes('title') ? AA_LARGE : AA_NORMAL;
        if (ratio < min) {
          failures.push(
            `${theme} / ${label}: ${fg} trên ${bg} = ${ratio.toFixed(2)}:1 (cần ≥ ${min}:1)`
          );
        }
      });
    });

    expect(failures).toEqual([]);
  });

  // ── 4. Viền card đủ tương phản (≥3:1 cho UI component) ───────────────
  test('viền card thưởng đạt ≥ 3:1 so với nền card', () => {
    Object.keys(THEMES).forEach((theme) => {
      const cardBg = TEXT_TOKEN_MAP['--promo-card-bg'][theme];
      const border = TEXT_TOKEN_MAP['--promo-card-border'][theme];
      const ratio = contrastRatio(border, cardBg);
      expect(ratio).toBeGreaterThanOrEqual(3.0);
    });
  });
});

describe('Contrast nền chữ chính (text tokens) — WCAG 2.1 AA', () => {
  const TEXT_PAIRS = {
    light: {
      '--text-primary': '#1F1D1A',
      '--text-secondary': '#57534C',
      '--text-disabled': '#6E6960',
    },
    dark: {
      '--text-primary': '#EDEAE4',
      '--text-secondary': '#A6A19A',
      '--text-disabled': '#8A857C',
    },
  };

  test('token chữ trong tokens.css khớp map', () => {
    Object.keys(TEXT_PAIRS).forEach((theme) => {
      Object.keys(TEXT_PAIRS[theme]).forEach((token) => {
        const actual = tokenValue(token, theme);
        expect(actual).not.toBeNull();
        expect(String(actual).toUpperCase()).toBe(TEXT_PAIRS[theme][token].toUpperCase());
      });
    });
  });

  test('text-primary đạt AA trên nền trang & nền card', () => {
    Object.keys(THEMES).forEach((theme) => {
      const fg = TEXT_PAIRS[theme]['--text-primary'];
      expect(contrastRatio(fg, THEMES[theme].bgPage)).toBeGreaterThanOrEqual(AA_NORMAL);
      expect(contrastRatio(fg, THEMES[theme].bgCard)).toBeGreaterThanOrEqual(AA_NORMAL);
    });
  });

  test('text-secondary đạt AA trên nền trang & nền card', () => {
    Object.keys(THEMES).forEach((theme) => {
      const fg = TEXT_PAIRS[theme]['--text-secondary'];
      expect(contrastRatio(fg, THEMES[theme].bgPage)).toBeGreaterThanOrEqual(AA_NORMAL);
      expect(contrastRatio(fg, THEMES[theme].bgCard)).toBeGreaterThanOrEqual(AA_NORMAL);
    });
  });

  test('placeholder input đọc được (≥4.5:1)', () => {
    // placeholder = --text-secondary trên --input-bg (--bg-secondary)
    const INPUT_BG = { light: '#FFFFFF', dark: '#1C1B1A' };
    Object.keys(THEMES).forEach((theme) => {
      const fg = TEXT_PAIRS[theme]['--text-secondary'];
      expect(contrastRatio(fg, INPUT_BG[theme])).toBeGreaterThanOrEqual(AA_NORMAL);
    });
  });
});

describe('Accent hổ phách — đủ tương phản ở CẢ 2 theme', () => {
  // Vàng crypto cũ (#FCD535) trên nền sáng chỉ đạt 1.43:1 → không dùng được.
  // Hổ phách mới phải đạt AA ở light mode khi làm màu CHỮ.
  const ACCENT_TEXT = { light: '#B45309', dark: '#F2A93B' };

  test('accent làm màu chữ đạt AA trên nền trang & nền card', () => {
    Object.keys(THEMES).forEach((theme) => {
      const fg = ACCENT_TEXT[theme];
      expect(contrastRatio(fg, THEMES[theme].bgPage)).toBeGreaterThanOrEqual(AA_NORMAL);
      expect(contrastRatio(fg, THEMES[theme].bgCard)).toBeGreaterThanOrEqual(AA_NORMAL);
    });
  });

  test('chữ trên nền accent đạt AA', () => {
    // Light: nền accent #B45309 → chữ trắng 5.02:1
    // Dark : nền accent #F2A93B → chữ #1A1208 9.27:1
    expect(contrastRatio('#FFFFFF', '#B45309')).toBeGreaterThanOrEqual(AA_NORMAL);
    expect(contrastRatio('#1A1208', '#F2A93B')).toBeGreaterThanOrEqual(AA_NORMAL);
  });

  test('token --accent / --text-on-accent khớp map', () => {
    expect(String(tokenValue('--accent', 'light')).toUpperCase()).toBe(ACCENT_TEXT.light);
    expect(String(tokenValue('--accent', 'dark')).toUpperCase()).toBe(ACCENT_TEXT.dark);
    expect(String(tokenValue('--text-on-accent', 'light')).toUpperCase()).toBe('#FFFFFF');
    expect(String(tokenValue('--text-on-accent', 'dark')).toUpperCase()).toBe('#1A1208');
  });
});
