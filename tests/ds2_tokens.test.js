const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const TOKENS = path.join(ROOT, 'public', 'css', 'tokens.css');
const GLASS = path.join(ROOT, 'public', 'css', 'glass-system.css');
const CHANGELOG = path.join(ROOT, 'docs', 'design-system', 'CHANGELOG.md');
const DS_TEST = path.join(ROOT, 'tests', 'design_system.test.js');
const CONTRAST_TEST = path.join(ROOT, 'tests', 'theme_contrast.test.js');
const GLASS_TEST = path.join(ROOT, 'tests', 'glass_system.test.js');

describe('DS2 token rollout', () => {
  test('tokens.css bổ sung alias 2.0 mà không đổi token 1.1', () => {
    const css = fs.readFileSync(TOKENS, 'utf8');
    expect(css).toContain('--ds-version: "2.0.0"');
    ['--glass-border-strong', '--glass-highlight-soft', '--glass-shadow-lifted', '--glass-bg-page', '--glass-tint-g3'].forEach((token) => {
      expect(css).toContain(token);
    });
    expect(css).toContain('--brand-primary:       #123252');
    expect(css).toContain('--accent:         #F2A93B');
  });

  test('glass-system.css nâng 2.0 và có rule modal/dropdown/drawer/toast/chart', () => {
    const css = fs.readFileSync(GLASS, 'utf8');
    expect(css).toContain('--glass-version: "2.0.0"');
    ['.glass-modal', '.glass-dropdown', '.glass-drawer', '.glass-toast', '.glass-chart'].forEach((selector) => {
      expect(css).toContain(selector);
    });
  });

  test('changelog và test contract được cập nhật theo version 2.0.0', () => {
    const changelog = fs.readFileSync(CHANGELOG, 'utf8');
    expect(changelog).toMatch(/2\.0\.0/);
    expect(fs.readFileSync(DS_TEST, 'utf8')).toContain('--ds-version: "2.0.0"');
    expect(fs.readFileSync(CONTRAST_TEST, 'utf8')).toMatch(/2\.0\.0|ds-version/);
    expect(fs.readFileSync(GLASS_TEST, 'utf8')).toContain('--glass-version: "2.0.0"');
  });
});
