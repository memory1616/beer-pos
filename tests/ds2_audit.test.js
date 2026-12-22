const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const AUDIT = path.join(ROOT, 'docs', 'ui-ux-transformation', 'DS2_AUDIT.md');

describe('DS2 audit report', () => {
  test('có bảng route và gaps có priority', () => {
    expect(fs.existsSync(AUDIT)).toBe(true);
    const body = fs.readFileSync(AUDIT, 'utf8');
    expect(body).toMatch(/route\s*→\s*view|route.*view/i);
    expect(body).toMatch(/P0/);
    expect(body).toMatch(/P1/);
    expect(body).toMatch(/P2/);
    expect(body).toMatch(/8c26a79/);
    expect(body).toMatch(/4b2dcb5/);
    expect(body).toMatch(/public\/css\/glass-system\.css/);
    expect(body).toMatch(/public\/css\/tokens\.css/);
    expect(body).toMatch(/audit\/ui-ux\/screenshots/);
  });

  test('ghi rõ rủi ro nghiệp vụ không được đụng', () => {
    const body = fs.readFileSync(AUDIT, 'utf8');
    ['{{DELIVERY_DATA}}', 'Dexie', 'service worker', 'ADMIN', 'DRIVER', 'hash'].forEach((term) => {
      expect(body.toLowerCase()).toContain(term.toLowerCase());
    });
  });
});
