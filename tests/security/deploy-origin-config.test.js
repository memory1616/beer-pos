describe('deploy origin configuration', () => {
  const fs = require('node:fs');
  const path = require('node:path');

  const root = path.resolve(__dirname, '..', '..');
  const ecosystemSource = fs.readFileSync(path.join(root, 'ecosystem.config.js'), 'utf8');
  const envExample = fs.readFileSync(path.join(root, '.env.example'), 'utf8');

  test('PM2 production default does not enable wildcard CORS', () => {
    expect(ecosystemSource).not.toMatch(/envOr\('ALLOWED_ORIGINS',\s*'\*'\)/);
  });

  test('example environment does not recommend wildcard CORS', () => {
    expect(envExample).not.toMatch(/^ALLOWED_ORIGINS=\*\s*$/m);
  });
});
