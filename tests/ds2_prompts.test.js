const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PROMPTS = path.join(ROOT, 'docs', 'ui-ux-transformation', 'prompts');

const REQUIRED = [
  'DS2_MASTER_PROMPT.md',
  'PHASE1_AUDIT_PROMPT.md',
  'PHASE2_TOKENS_PROMPT.md',
  'PHASE3_LIBRARY_PROMPT.md',
  'PHASE4_LAYOUT_DASHBOARD_PROMPT.md',
  'PHASE5_POS_INVENTORY_KEG_DEBT_PROMPT.md',
  'PHASE6_CUSTOMER_REPORT_PAYMENT_PURCHASE_PROMPT.md',
  'PHASE7_DELIVERY_DRIVER_PROMPT.md',
  'PHASE8_THEME_RESPONSIVE_PROMPT.md',
  'PHASE9_REGRESSION_VISUAL_PROMPT.md',
  'PROMPT_REVIEW.md',
];

describe('DS2 prompt pack', () => {
  test('đủ 11 prompt trong thư mục riêng', () => {
    expect(fs.existsSync(PROMPTS)).toBe(true);
    REQUIRED.forEach((name) => {
      expect(fs.existsSync(path.join(PROMPTS, name))).toBe(true);
    });
  });

  test('mỗi prompt dẫn chứng file thực tế', () => {
    REQUIRED.filter((name) => name !== 'PROMPT_REVIEW.md').forEach((name) => {
      const body = fs.readFileSync(path.join(PROMPTS, name), 'utf8');
      expect(body).toMatch(/public\/css\/(?:glass-system|tokens|design-system)\.css/);
      expect(body).toMatch(/tests\//);
      expect(body.length).toBeGreaterThan(600);
    });
  });

  test('review chéo ghi ma trận phủ và xung đột đã loại', () => {
    const body = fs.readFileSync(path.join(PROMPTS, 'PROMPT_REVIEW.md'), 'utf8');
    REQUIRED.forEach((name) => expect(body).toContain(name));
    expect(body).toMatch(/xung đột|conflict/i);
    expect(body).toMatch(/tests?/i);
  });
});
