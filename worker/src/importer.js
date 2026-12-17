// Impor data lama dari Google Sheet (CSV diparse di browser, dikirim per potongan maks 500 baris).
import { bad, str, int } from './util.js';
import * as S from './services.js';

const MAX_ROWS = 500;

async function ensurePackage(env, name, prices, cache) {
  const key = name.toLowerCase();
  if (cache.has(key)) return cache.get(key);
  let pkg = await S.findPackageByName(env, name);
  if (!pkg) pkg = await S.createPackage(env, { name, price: int(prices[name], 0) ?? 0 });
  cache.set(key, pkg);
  return pkg;
}

export async function importRows(env, type, rows, options) {
  if (!Array.isArray(rows) || !rows.length) throw bad('Tidak ada data untuk diimpor');
  if (rows.length > MAX_ROWS) throw bad(`Maksimal ${MAX_ROWS} baris per kiriman`);
  const prices = options.prices || {};
  const adminName = str(options.adminName, 40).toLowerCase();
  const now = Date.now();
  let imported = 0;
  let skipped = 0;
  const stmts = [];

  if (type === 'users') {
    for (const r of rows) {
      const username = str(r.username, 40);
      const hash = str(r.hash, 300);
      if (!username || !hash) { skipped++; continue; }
      const role = r.role === 'admin' || username.toLowerCase() === adminName ? 'admin' : 'user';
      stmts.push(env.DB.prepare('INSERT OR IGNORE INTO users (username, password_hash, role, created_at) VALUES (?, ?, ?, ?) RETURNING id')
        .bind(username, hash.startsWith('pbkdf2$') ? hash : 'legacy$' + hash, role, now));
    }
  } else if (type === 'accounts') {
    const cache = new Map();
    for (const r of rows) {
      const name = str(r.package, 60);
      const email = str(r.email);
      const password = str(r.password);
      const status = str(r.status).toUpperCase();
      if (!name || !email || !password || (status && status !== 'READY')) { skipped++; continue; }
      const pkg = await ensurePackage(env, name, prices, cache);
      stmts.push(env.DB.prepare(
        `INSERT INTO accounts (package_id, email, password, created_at)
         SELECT ?1, ?2, ?3, ?4 WHERE NOT EXISTS (SELECT 1 FROM accounts WHERE email = ?2 COLLATE NOCASE) RETURNING id`,
      ).bind(pkg.id, email, password, now));
    }
  } else if (type === 'sold') {
    const { results: pkgs } = await env.DB.prepare('SELECT * FROM packages').all();
    const pkgMap = new Map(pkgs.map((p) => [p.name.toLowerCase(), p]));
    for (const r of rows) {
      const name = str(r.package, 60);
      const email = str(r.email);
      const buyer = str(r.buyer, 40) || 'unknown';
      const ts = int(r.ts, 0);
      if (!name || !email) { skipped++; continue; }
      const role = r.role === 'admin' || buyer.toLowerCase() === adminName ? 'admin' : 'user';
      let price = int(r.price);
      if (price === null) {
        const pkg = pkgMap.get(name.toLowerCase());
        const base = pkg ? pkg.price : int(prices[name], 0);
        price = role === 'admin' ? (pkg ? S.adminPrice(pkg) : base * 2) : base;
      }
      stmts.push(env.DB.prepare(
        `INSERT INTO archive_sold (package_name, email, password, buyer, role, price, sold_at, source)
         SELECT ?1, ?2, ?3, ?4, ?5, ?6, ?7, 'import'
          WHERE NOT EXISTS (SELECT 1 FROM archive_sold WHERE email = ?2 AND sold_at = ?7 AND buyer = ?4) RETURNING id`,
      ).bind(name, email, str(r.password), buyer, role, price, ts || now));
    }
  } else if (type === 'monthly') {
    for (const r of rows) {
      const label = str(r.label, 40);
      const period = S.parseMonthLabel(label);
      if (!period) { skipped++; continue; }
      const total = int(String(r.total ?? '').replace(/[^\d-]/g, ''), 0);
      const count = int(String(r.count ?? '').replace(/[^\d]/g, ''), 0);
      stmts.push(env.DB.prepare(
        `INSERT INTO monthly_revenue (period, label, total, count, created_at) VALUES (?, ?, ?, ?, ?)
         ON CONFLICT(period) DO NOTHING RETURNING period`,
      ).bind(period, label, total, count, now));
    }
  } else {
    throw bad('Tipe impor tidak dikenal');
  }

  for (let i = 0; i < stmts.length; i += 100) {
    const res = await env.DB.batch(stmts.slice(i, i + 100));
    // Hitung dari RETURNING: lebih andal daripada meta.changes untuk INSERT ... SELECT
    for (const r of res) {
      if (r.results?.length) imported++;
      else skipped++;
    }
  }
  return { type, imported, skipped };
}
