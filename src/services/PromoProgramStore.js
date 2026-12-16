function assertLines(tiers) {
  for (const tier of tiers || []) {
    for (const buy of tier.buys || []) {
      if (!(Number(buy.quantity) > 0)) throw new Error('số mua phải lớn hơn 0');
      if (buy.measure === 'product' && !buy.product_id) throw new Error('dòng mua sản phẩm phải chọn sản phẩm');
    }
    for (const gift of tier.gifts || []) {
      if (!(Number(gift.quantity) > 0)) throw new Error('số tặng phải lớn hơn 0');
      if (!gift.beer_color && !gift.product_id) throw new Error('dòng tặng phải chọn sản phẩm hoặc màu bia');
    }
  }
}

function assertShape(input) {
  const tiers = input.tiers || [];
  const colors = input.colorThresholds || [];
  if (input.kind === 'keg_color') {
    if (tiers.length > 0) throw new Error('keg_color không có mốc mua');
    if (colors.length !== 2) throw new Error('keg_color cần đúng hai ngưỡng');
    const low = Number(colors[0].threshold);
    const high = Number(colors[1].threshold);
    if (!(low > 0) || !(high > low)) throw new Error('mốc sau phải lớn hơn mốc trước và cả hai phải dương');
    if (Number(colors[0].reward) < 0 || Number(colors[1].reward) < 0) throw new Error('số tặng không được âm');
    return;
  }
  assertLines(tiers);
  if (input.kind === 'repeat') {
    if (tiers.length !== 1) throw new Error('repeat cần đúng một mốc');
    return;
  }
  if (input.kind === 'tier') {
    if (tiers.length < 1) throw new Error('tier cần ít nhất một mốc');
    const ranks = tiers.map((tier) => tier.rank);
    if (new Set(ranks).size !== ranks.length) throw new Error('rank trùng');
    return;
  }
  throw new Error('kind không hợp lệ');
}

function listPrograms(db) {
  const programs = db.prepare('SELECT * FROM promo_programs ORDER BY sort_order, id').all();
  return programs.map((program) => hydrate(db, program));
}

function hydrate(db, program) {
  const tiers = db.prepare(
    'SELECT * FROM promo_tiers WHERE program_id = ? ORDER BY rank, id'
  ).all(program.id).map((tier) => ({
    id: tier.id,
    rank: tier.rank,
    buys: db.prepare('SELECT measure, product_id, quantity FROM promo_buy_lines WHERE tier_id = ? ORDER BY id').all(tier.id),
    gifts: db.prepare('SELECT product_id, beer_color, quantity FROM promo_gift_lines WHERE tier_id = ? ORDER BY id').all(tier.id),
  }));
  const colorThresholds = db.prepare(
    'SELECT threshold, reward, sort_order FROM promo_color_thresholds WHERE program_id = ? ORDER BY sort_order, id'
  ).all(program.id);
  return { ...program, tiers, colorThresholds };
}

function writeChildren(db, programId, input) {
  const tierIds = db.prepare('SELECT id FROM promo_tiers WHERE program_id = ?').all(programId).map((row) => row.id);
  for (const tierId of tierIds) {
    db.prepare('DELETE FROM promo_buy_lines WHERE tier_id = ?').run(tierId);
    db.prepare('DELETE FROM promo_gift_lines WHERE tier_id = ?').run(tierId);
  }
  db.prepare('DELETE FROM promo_tiers WHERE program_id = ?').run(programId);
  db.prepare('DELETE FROM promo_color_thresholds WHERE program_id = ?').run(programId);

  if (input.kind === 'keg_color') {
    const insert = db.prepare(
      'INSERT INTO promo_color_thresholds (program_id, threshold, reward, sort_order) VALUES (?, ?, ?, ?)'
    );
    input.colorThresholds.forEach((row, index) => {
      insert.run(programId, row.threshold, row.reward, row.sort_order == null ? index + 1 : row.sort_order);
    });
    return;
  }

  const insertTier = db.prepare('INSERT INTO promo_tiers (program_id, rank) VALUES (?, ?)');
  const insertBuy = db.prepare(
    'INSERT INTO promo_buy_lines (tier_id, measure, product_id, quantity) VALUES (?, ?, ?, ?)'
  );
  const insertGift = db.prepare(
    'INSERT INTO promo_gift_lines (tier_id, product_id, beer_color, quantity) VALUES (?, ?, ?, ?)'
  );
  for (const tier of input.tiers) {
    const tierId = insertTier.run(programId, tier.rank).lastInsertRowid;
    for (const buy of tier.buys || []) insertBuy.run(tierId, buy.measure, buy.product_id ?? null, buy.quantity);
    for (const gift of tier.gifts || []) insertGift.run(tierId, gift.product_id ?? null, gift.beer_color ?? null, gift.quantity);
  }
}

function writeProgram(db, id, input) {
  db.prepare(`
    UPDATE promo_programs
       SET code = ?, name = ?, kind = ?, pay_timing = ?, delivery = ?, enabled = ?,
           starts_on = ?, ends_on = ?, customer_flag = ?, sort_order = ?, updated_at = CURRENT_TIMESTAMP
     WHERE id = ?
  `).run(
    input.code, input.name, input.kind, input.pay_timing, input.delivery,
    input.enabled ? 1 : 0, input.starts_on || null, input.ends_on || null,
    input.customer_flag || null, input.sort_order || 0, id
  );
  writeChildren(db, id, input);
}

function createProgram(db, input) {
  assertShape(input);
  const tx = db.transaction(() => {
    const id = db.prepare(`
      INSERT INTO promo_programs
        (code, name, kind, pay_timing, delivery, enabled, starts_on, ends_on, customer_flag, sort_order)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(
      input.code || null, input.name, input.kind, input.pay_timing, input.delivery,
      input.enabled ? 1 : 0, input.starts_on || null, input.ends_on || null,
      input.customer_flag || null, input.sort_order || 0
    ).lastInsertRowid;
    writeChildren(db, id, input);
    return id;
  });
  return tx();
}

function updateProgram(db, id, input) {
  assertShape(input);
  const existing = db.prepare('SELECT id FROM promo_programs WHERE id = ?').get(id);
  if (!existing) throw new Error('không thấy chương trình');
  db.transaction(() => writeProgram(db, id, input))();
  return hydrate(db, db.prepare('SELECT * FROM promo_programs WHERE id = ?').get(id));
}

function deleteProgram(db, id) {
  db.transaction(() => {
    writeChildren(db, id, { kind: 'tier', tiers: [] });
    db.prepare('DELETE FROM promo_programs WHERE id = ?').run(id);
  })();
}

function rememberGiftProduct(db, programCode, beerColor, productId) {
  if (!productId) return;
  const table = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='promo_programs'").get();
  if (!table) return;
  const cols = db.prepare('PRAGMA table_info(promo_programs)').all().map((col) => col.name);
  if (!cols.includes('gold_product_id')) db.exec('ALTER TABLE promo_programs ADD COLUMN gold_product_id INTEGER');
  if (!cols.includes('black_product_id')) db.exec('ALTER TABLE promo_programs ADD COLUMN black_product_id INTEGER');
  const column = beerColor === 'black' ? 'black_product_id' : 'gold_product_id';
  db.prepare(
    `UPDATE promo_programs SET ${column} = ? WHERE code = ? AND ${column} IS NULL`
  ).run(productId, programCode);
}

module.exports = {
  listPrograms,
  createProgram,
  updateProgram,
  deleteProgram,
  rememberGiftProduct,
};
