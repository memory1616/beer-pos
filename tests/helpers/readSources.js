const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..', '..');

const SALES_CLIENT_FILES = [
  'sales-state.js',
  'sales-core.js',
  'sales-invoice.js',
  'sales-edit.js',
  'sales-pos.js',
  'sales-checkout.js',
  'sales-kegs.js',
  'sales.js'
];

function readSalesClient() {
  return SALES_CLIENT_FILES.map((name) =>
    fs.readFileSync(path.join(ROOT, 'public', 'js', name), 'utf8')
  ).join('\n');
}

function readSalesRoute() {
  const dir = path.join(ROOT, 'routes', 'api', 'sale-handlers');
  const parts = fs
    .readdirSync(dir)
    .filter((name) => name.endsWith('.js'))
    .sort()
    .map((name) => fs.readFileSync(path.join(dir, name), 'utf8'));
  parts.push(fs.readFileSync(path.join(ROOT, 'routes', 'api', 'sales.js'), 'utf8'));
  return parts.join('\n');
}

function readPromotionService() {
  return fs.readFileSync(path.join(ROOT, 'src', 'services', 'PromotionService.js'), 'utf8');
}

function readDebtsSource() {
  return (
    fs.readFileSync(path.join(ROOT, 'views', 'debts.html'), 'utf8') +
    '\n' +
    fs.readFileSync(path.join(ROOT, 'public', 'js', 'debts.js'), 'utf8')
  );
}

module.exports = {
  ROOT,
  readSalesClient,
  readSalesRoute,
  readPromotionService,
  readDebtsSource
};
