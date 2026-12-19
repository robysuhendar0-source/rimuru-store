import { HttpError, bad, str, int, wibDateToMs, wibTodayStart, monthRange, periodLabel, wibParts, MONTHS_ID } from './util.js';
import { hashPassword, validatePassword, validateUsername } from './auth.js';
import { injectCurrencyToGame, parseAmount } from './inject.js';

export const GENERATE_COOLDOWN_MS = 3000;
export const INJECT_PACKAGE_NAME = 'Inject Currency';
export const INJECT_PRICE_ADMIN = 20000;
export const INJECT_PRICE_RESELLER = 10000;
export const injectPrice = (role) => (role === 'admin' ? INJECT_PRICE_ADMIN : INJECT_PRICE_RESELLER);
const WIB_SQL_OFFSET = 25200000; // 7 jam dalam ms, untuk strftime di SQL

// ======================= PAKET =======================

export function adminPrice(pkg) {
  return pkg.price_admin ?? pkg.price * 2;
}

export async function listPackages(env, { includeInactive = false } = {}) {
  const { results } = await env.DB.prepare(
    `SELECT p.*, (SELECT COUNT(*) FROM accounts a WHERE a.package_id = p.id) AS stock
       FROM packages p ${includeInactive ? '' : 'WHERE p.active = 1'}
      ORDER BY p.sort_order, p.id`,
  ).all();
  return results;
}

export async function getPackage(env, id) {
  const pkg = await env.DB.prepare('SELECT * FROM packages WHERE id = ?').bind(int(id)).first();
  if (!pkg) throw new HttpError(404, 'Paket tidak ditemukan');
  return pkg;
}

export async function findPackageByName(env, name) {
  return env.DB.prepare('SELECT * FROM packages WHERE name = ? COLLATE NOCASE').bind(str(name, 60)).first();
}

function packageFields(body, partial) {
  const out = {};
  if (!partial || body.name !== undefined) {
    out.name = str(body.name, 60);
    if (!out.name) throw bad('Nama paket wajib diisi');
  }
  if (!partial || body.price !== undefined) {
    out.price = int(body.price);
    if (out.price === null || out.price < 0) throw bad('Harga tidak valid');
  }
  if (body.price_admin !== undefined) {
    const empty = body.price_admin === null || body.price_admin === '';
    out.price_admin = empty ? null : int(body.price_admin);
    if (!empty && (out.price_admin === null || out.price_admin < 0)) throw bad('Harga admin tidak valid');
  }
  if (body.sort_order !== undefined) out.sort_order = int(body.sort_order, 0);
  if (body.active !== undefined) out.active = body.active ? 1 : 0;
  return out;
}

export async function createPackage(env, body) {
  const f = packageFields(body, false);
  if (await findPackageByName(env, f.name)) throw bad(`Paket "${f.name}" sudah ada`);
  if (f.sort_order === undefined) {
    const r = await env.DB.prepare('SELECT COALESCE(MAX(sort_order), 0) + 1 AS n FROM packages').first();
    f.sort_order = r.n;
  }
  return env.DB.prepare(
    'INSERT INTO packages (name, price, price_admin, sort_order, active, created_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING *',
  ).bind(f.name, f.price, f.price_admin ?? null, f.sort_order, f.active ?? 1, Date.now()).first();
}

export async function updatePackage(env, id, body) {
  const pkg = await getPackage(env, id);
  const f = packageFields(body, true);
  if (f.name && f.name.toLowerCase() !== pkg.name.toLowerCase()) {
    if (await findPackageByName(env, f.name)) throw bad(`Paket "${f.name}" sudah ada`);
  }
  const keys = Object.keys(f);
  if (!keys.length) return pkg;
  return env.DB.prepare(`UPDATE packages SET ${keys.map((k) => `${k} = ?`).join(', ')} WHERE id = ? RETURNING *`)
    .bind(...keys.map((k) => f[k]), pkg.id).first();
}

export async function deletePackage(env, id) {
  const pkg = await getPackage(env, id);
  const r = await env.DB.prepare('SELECT COUNT(*) AS n FROM accounts WHERE package_id = ?').bind(pkg.id).first();
  if (r.n > 0) throw bad(`Paket masih punya ${r.n} stok. Hapus/pindahkan stoknya dulu, atau nonaktifkan paket.`);
  await env.DB.prepare('DELETE FROM packages WHERE id = ?').bind(pkg.id).run();
  return pkg;
}

// ======================= STOK =======================

/** Ubah teks "email|password" per baris jadi daftar akun. */
export function parseStockText(text) {
  const valid = [];
  let invalid = 0;
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const parts = line.split('|').map((s) => s.trim());
    if (parts.length < 2 || !parts[0] || !parts[1]) { invalid++; continue; }
    valid.push({ email: parts[0].slice(0, 200), password: parts[1].slice(0, 200), note: parts.slice(2).join('|').slice(0, 300) || null });
  }
  return { valid, invalid };
}

export async function addStock(env, packageId, text) {
  const pkg = await getPackage(env, packageId);
  const { valid, invalid } = parseStockText(text);
  if (!valid.length) throw bad('Tidak ada baris valid. Format: email|password (satu akun per baris)');
  if (valid.length > 2000) throw bad('Maksimal 2000 akun sekali tambah');

  // Lewati yang sudah ada di stok atau duplikat di input
  const seen = new Set();
  const existing = new Set();
  for (let i = 0; i < valid.length; i += 90) {
    const chunk = valid.slice(i, i + 90).map((a) => a.email);
    const { results } = await env.DB.prepare(`SELECT email FROM accounts WHERE email IN (${chunk.map(() => '?').join(',')})`).bind(...chunk).all();
    results.forEach((r) => existing.add(r.email.toLowerCase()));
  }
  const toInsert = valid.filter((a) => {
    const k = a.email.toLowerCase();
    if (existing.has(k) || seen.has(k)) return false;
    seen.add(k);
    return true;
  });

  const now = Date.now();
  const stmt = env.DB.prepare('INSERT INTO accounts (package_id, email, password, note, created_at) VALUES (?, ?, ?, ?, ?)');
  for (let i = 0; i < toInsert.length; i += 100) {
    await env.DB.batch(toInsert.slice(i, i + 100).map((a) => stmt.bind(pkg.id, a.email, a.password, a.note, now)));
  }

  // Info: berapa yang pernah terjual (mungkin salah input)
  let alreadySold = 0;
  for (let i = 0; i < toInsert.length; i += 90) {
    const chunk = toInsert.slice(i, i + 90).map((a) => a.email);
    const r = await env.DB.prepare(`SELECT COUNT(DISTINCT email) AS n FROM archive_sold WHERE email IN (${chunk.map(() => '?').join(',')})`).bind(...chunk).first();
    alreadySold += r.n;
  }

  return { package: pkg.name, added: toInsert.length, duplicates: valid.length - toInsert.length, invalid, alreadySold };
}

export async function listStock(env, { packageId, q, page = 1, limit = 50 }) {
  const where = [];
  const args = [];
  if (packageId) { where.push('a.package_id = ?'); args.push(int(packageId)); }
  if (q) { where.push('(a.email LIKE ? OR a.note LIKE ?)'); args.push(`%${q}%`, `%${q}%`); }
  const w = where.length ? 'WHERE ' + where.join(' AND ') : '';
  limit = Math.min(Math.max(int(limit, 50), 1), 500);
  const offset = (Math.max(int(page, 1), 1) - 1) * limit;
  const total = await env.DB.prepare(`SELECT COUNT(*) AS n FROM accounts a ${w}`).bind(...args).first();
  const { results } = await env.DB.prepare(
    `SELECT a.*, p.name AS package_name FROM accounts a JOIN packages p ON p.id = a.package_id ${w}
      ORDER BY p.sort_order, a.id LIMIT ? OFFSET ?`,
  ).bind(...args, limit, offset).all();
  return { total: total.n, page: Math.floor(offset / limit) + 1, limit, items: results };
}

export async function updateStock(env, id, body) {
  const acc = await env.DB.prepare('SELECT * FROM accounts WHERE id = ?').bind(int(id)).first();
  if (!acc) throw new HttpError(404, 'Akun stok tidak ditemukan');
  const email = body.email !== undefined ? str(body.email) : acc.email;
  const password = body.password !== undefined ? str(body.password) : acc.password;
  const note = body.note !== undefined ? (str(body.note, 300) || null) : acc.note;
  const packageId = body.package_id !== undefined ? (await getPackage(env, body.package_id)).id : acc.package_id;
  if (!email || !password) throw bad('Email dan password wajib diisi');
  return env.DB.prepare('UPDATE accounts SET email = ?, password = ?, note = ?, package_id = ? WHERE id = ? RETURNING *')
    .bind(email, password, note, packageId, acc.id).first();
}

export async function deleteStock(env, ids) {
  ids = (Array.isArray(ids) ? ids : [ids]).map((x) => int(x)).filter((x) => x);
  if (!ids.length) throw bad('Tidak ada akun dipilih');
  let deleted = 0;
  for (let i = 0; i < ids.length; i += 90) {
    const chunk = ids.slice(i, i + 90);
    const r = await env.DB.prepare(`DELETE FROM accounts WHERE id IN (${chunk.map(() => '?').join(',')})`).bind(...chunk).run();
    deleted += r.meta.changes;
  }
  return { deleted };
}

export async function deleteStockByEmail(env, email) {
  const r = await env.DB.prepare('DELETE FROM accounts WHERE email = ? COLLATE NOCASE').bind(str(email)).run();
  return { deleted: r.meta.changes };
}

/** Cari akun (stok & terjual) berdasarkan email. */
export async function findAccount(env, q) {
  q = str(q);
  if (!q) throw bad('Masukkan email yang dicari');
  const stock = await env.DB.prepare(
    `SELECT a.id, a.email, a.password, p.name AS package_name, a.created_at FROM accounts a
       JOIN packages p ON p.id = a.package_id WHERE a.email LIKE ? LIMIT 20`,
  ).bind(`%${q}%`).all();
  const sold = await env.DB.prepare('SELECT * FROM archive_sold WHERE email LIKE ? ORDER BY sold_at DESC LIMIT 20').bind(`%${q}%`).all();
  return { stock: stock.results, sold: sold.results };
}

// ======================= GENERATE / PENJUALAN =======================

/**
 * Ambil 1 akun tertua dari stok paket secara atomik: salin ke archive_sold lalu hapus dari stok.
 * Batch D1 berjalan sebagai satu transaksi, jadi dua generate bersamaan tidak pernah dapat akun yang sama.
 */
export async function takeAccount(env, pkg, buyer, role, price, source) {
  const pick = '(SELECT id FROM accounts WHERE package_id = ?1 ORDER BY id LIMIT 1)';
  const [ins] = await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO archive_sold (package_name, email, password, buyer, role, price, sold_at, source)
       SELECT ?2, email, password, ?3, ?4, ?5, ?6, ?7 FROM accounts WHERE id = ${pick} RETURNING *`,
    ).bind(pkg.id, pkg.name, buyer, role, price, Date.now(), source),
    env.DB.prepare(`DELETE FROM accounts WHERE id = ${pick}`).bind(pkg.id),
  ]);
  return ins.results[0] || null;
}

/** Generate untuk user yang login. Cek paket, cooldown 3 detik, lalu ambil akun. */
export async function generateFor(env, user, packageId, source = 'web') {
  const pkg = await getPackage(env, packageId);
  if (!pkg.active) throw bad('Paket sedang tidak aktif');
  const now = Date.now();
  const ok = await env.DB.prepare('UPDATE users SET last_generate_at = ? WHERE id = ? AND last_generate_at <= ? RETURNING id')
    .bind(now, user.id, now - GENERATE_COOLDOWN_MS).first();
  if (!ok) throw new HttpError(429, 'Terlalu cepat, tunggu 3 detik!');
  const price = user.role === 'admin' ? adminPrice(pkg) : pkg.price;
  const sale = await takeAccount(env, pkg, user.username, user.role, price, source);
  if (!sale) throw new HttpError(409, `Stok ${pkg.name} habis!`);
  return sale;
}

/** Inject currency (silver/gold/EXP) ke akun target, lalu catat transaksinya. */
export async function injectCurrency(env, user, body, source = 'web') {
  const email = str(body.email, 200);
  const password = str(body.password, 200);
  if (!email || !password) throw bad('Email dan password akun target wajib diisi');
  const silver = parseAmount(body.silver, 'Silver');
  const gold = parseAmount(body.gold, 'Gold');
  const exp = parseAmount(body.exp, 'EXP');
  if (silver === null && gold === null && exp === null) throw bad('Isi minimal salah satu: Silver, Gold, atau EXP');

  await injectCurrencyToGame(env, { email, password, silver, gold, exp });

  const price = injectPrice(user.role);
  const sale = await env.DB.prepare(
    `INSERT INTO archive_sold
       (package_name, email, password, buyer, role, price, sold_at, source, inject_silver, inject_gold, inject_exp)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING *`,
  ).bind(INJECT_PACKAGE_NAME, email, password, user.username, user.role, price, Date.now(), source, silver, gold, exp).first();
  return sale;
}

function salesFilter({ from, to, user, pkg, q, source }) {
  const where = [];
  const args = [];
  const f = wibDateToMs(from);
  const t = wibDateToMs(to);
  if (f !== null) { where.push('sold_at >= ?'); args.push(f); }
  if (t !== null) { where.push('sold_at < ?'); args.push(t + 86400000); }
  if (user) { where.push('buyer = ? COLLATE NOCASE'); args.push(user); }
  if (pkg) { where.push('package_name = ? COLLATE NOCASE'); args.push(pkg); }
  if (q) { where.push('email LIKE ?'); args.push(`%${q}%`); }
  if (source) { where.push('source = ?'); args.push(source); }
  return { w: where.length ? 'WHERE ' + where.join(' AND ') : '', args };
}

export async function listSales(env, opts) {
  const { w, args } = salesFilter(opts);
  const all = opts.limit === 'all';
  const limit = all ? 100000 : Math.min(Math.max(int(opts.limit, 50), 1), 500);
  const offset = all ? 0 : (Math.max(int(opts.page, 1), 1) - 1) * limit;
  const sum = await env.DB.prepare(`SELECT COUNT(*) AS n, COALESCE(SUM(price), 0) AS total FROM archive_sold ${w}`).bind(...args).first();
  const { results } = await env.DB.prepare(`SELECT * FROM archive_sold ${w} ORDER BY sold_at DESC, id DESC LIMIT ? OFFSET ?`)
    .bind(...args, limit, offset).all();
  return { total: sum.n, revenue: sum.total, page: Math.floor(offset / limit) + 1, limit, items: results };
}

export async function deleteSale(env, id) {
  const r = await env.DB.prepare('DELETE FROM archive_sold WHERE id = ? RETURNING *').bind(int(id)).first();
  if (!r) throw new HttpError(404, 'Transaksi tidak ditemukan');
  return r;
}

/** Batalkan penjualan: akun dikembalikan ke stok paket dengan nama yang sama. */
export async function restoreSale(env, id) {
  const sale = await env.DB.prepare('SELECT * FROM archive_sold WHERE id = ?').bind(int(id)).first();
  if (!sale) throw new HttpError(404, 'Transaksi tidak ditemukan');
  if (sale.source === 'inject') throw bad('Transaksi inject tidak punya akun stok untuk dikembalikan');
  const pkg = await findPackageByName(env, sale.package_name);
  if (!pkg) throw bad(`Paket "${sale.package_name}" sudah tidak ada. Buat paketnya dulu.`);
  await env.DB.batch([
    env.DB.prepare('INSERT INTO accounts (package_id, email, password, note, created_at) VALUES (?, ?, ?, ?, ?)')
      .bind(pkg.id, sale.email, sale.password, 'dikembalikan dari penjualan', Date.now()),
    env.DB.prepare('DELETE FROM archive_sold WHERE id = ?').bind(sale.id),
  ]);
  return sale;
}

// ======================= STATISTIK =======================

export async function userStats(env, username) {
  const today = wibTodayStart();
  const r = await env.DB.prepare(
    `SELECT COUNT(*) AS total_sold, COALESCE(SUM(price), 0) AS revenue,
            COALESCE(SUM(CASE WHEN sold_at >= ?2 THEN 1 ELSE 0 END), 0) AS sold_today,
            COALESCE(SUM(CASE WHEN sold_at >= ?2 THEN price ELSE 0 END), 0) AS revenue_today
       FROM archive_sold WHERE buyer = ?1 COLLATE NOCASE`,
  ).bind(username, today).first();
  return r;
}

export async function globalStats(env, opts = {}) {
  const { w, args } = salesFilter(opts);
  const today = wibTodayStart();
  const [totals, byPackage, byUser, stock, todayRow] = await env.DB.batch([
    env.DB.prepare(
      `SELECT COUNT(*) AS sold, COALESCE(SUM(price), 0) AS revenue,
              COALESCE(SUM(CASE WHEN role = 'admin' THEN price ELSE 0 END), 0) AS admin_revenue,
              COALESCE(SUM(CASE WHEN role != 'admin' THEN price ELSE 0 END), 0) AS reseller_revenue
         FROM archive_sold ${w}`,
    ).bind(...args),
    env.DB.prepare(`SELECT package_name, COUNT(*) AS sold, SUM(price) AS revenue FROM archive_sold ${w} GROUP BY package_name ORDER BY sold DESC`).bind(...args),
    env.DB.prepare(
      `SELECT buyer AS user, MAX(role) AS role, COUNT(*) AS sold, SUM(price) AS revenue, MAX(sold_at) AS last_sale
         FROM archive_sold ${w} GROUP BY buyer COLLATE NOCASE ORDER BY revenue DESC`,
    ).bind(...args),
    env.DB.prepare('SELECT COUNT(*) AS n FROM accounts'),
    env.DB.prepare('SELECT COUNT(*) AS sold, COALESCE(SUM(price), 0) AS revenue FROM archive_sold WHERE sold_at >= ?').bind(today),
  ]);
  return {
    ...totals.results[0],
    stock: stock.results[0].n,
    today: todayRow.results[0],
    byPackage: byPackage.results,
    byUser: byUser.results,
  };
}

// ======================= OMSET BULANAN =======================

export async function computeMonth(env, y, m) {
  const [start, end] = monthRange(y, m);
  return env.DB.prepare(
    `SELECT COUNT(*) AS count, COALESCE(SUM(price), 0) AS total,
            COALESCE(SUM(CASE WHEN role = 'admin' THEN price ELSE 0 END), 0) AS admin_total,
            COALESCE(SUM(CASE WHEN role != 'admin' THEN price ELSE 0 END), 0) AS reseller_total
       FROM archive_sold WHERE sold_at >= ? AND sold_at < ?`,
  ).bind(start, end).first();
}

/** Gabungan: dihitung langsung dari riwayat, ditambah rekap lama (impor) untuk bulan yang riwayatnya tidak ada. */
export async function monthlyRevenue(env) {
  const { results: live } = await env.DB.prepare(
    `SELECT strftime('%Y-%m', (sold_at + ${WIB_SQL_OFFSET}) / 1000, 'unixepoch') AS period,
            COUNT(*) AS count, SUM(price) AS total,
            SUM(CASE WHEN role = 'admin' THEN price ELSE 0 END) AS admin_total,
            SUM(CASE WHEN role != 'admin' THEN price ELSE 0 END) AS reseller_total
       FROM archive_sold GROUP BY period`,
  ).all();
  const { results: snaps } = await env.DB.prepare('SELECT * FROM monthly_revenue').all();
  const map = new Map();
  for (const s of snaps) map.set(s.period, { ...s, source: 'rekap' });
  for (const l of live) {
    const snap = map.get(l.period);
    map.set(l.period, { ...l, label: periodLabel(l.period), source: 'live', reported_at: snap?.reported_at ?? null });
  }
  return [...map.values()].sort((a, b) => b.period.localeCompare(a.period));
}

/** Parse label bulan dari sheet lama, contoh "November 2025" / "Mei 2025" -> "2025-11". */
export function parseMonthLabel(label) {
  const s = str(label).toLowerCase();
  const iso = /^(\d{4})-(\d{1,2})/.exec(s);
  if (iso) return `${iso[1]}-${iso[2].padStart(2, '0')}`;
  const en = ['january', 'february', 'march', 'april', 'may', 'june', 'july', 'august', 'september', 'october', 'november', 'december'];
  const id = MONTHS_ID.map((x) => x.toLowerCase());
  const m = /([a-z]+)\s+(\d{4})/.exec(s);
  if (!m) return null;
  let idx = en.indexOf(m[1]);
  if (idx < 0) idx = id.indexOf(m[1]);
  if (idx < 0) idx = en.findIndex((x) => x.startsWith(m[1].slice(0, 3)));
  if (idx < 0) return null;
  return `${m[2]}-${String(idx + 1).padStart(2, '0')}`;
}

export function previousMonth(ts = Date.now()) {
  const t = wibParts(ts);
  return t.m === 1 ? { y: t.y - 1, m: 12 } : { y: t.y, m: t.m - 1 };
}

// ======================= USER =======================

export async function listUsers(env) {
  const { results } = await env.DB.prepare(
    `SELECT u.id, u.username, u.role, u.active, u.created_at,
            (SELECT COUNT(*) FROM archive_sold s WHERE s.buyer = u.username COLLATE NOCASE) AS sold,
            (SELECT COALESCE(SUM(price), 0) FROM archive_sold s WHERE s.buyer = u.username COLLATE NOCASE) AS revenue
       FROM users u ORDER BY u.role, u.username`,
  ).all();
  return results;
}

export async function findUser(env, idOrName) {
  const byId = int(idOrName);
  const u = byId && String(byId) === String(idOrName)
    ? await env.DB.prepare('SELECT * FROM users WHERE id = ?').bind(byId).first()
    : await env.DB.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE').bind(str(idOrName, 40)).first();
  if (!u) throw new HttpError(404, 'User tidak ditemukan');
  return u;
}

export async function createUser(env, { username, password, role }) {
  username = str(username, 40);
  validateUsername(username);
  validatePassword(password);
  role = role === 'admin' ? 'admin' : 'user';
  const exists = await env.DB.prepare('SELECT id FROM users WHERE username = ? COLLATE NOCASE').bind(username).first();
  if (exists) throw bad(`User "${username}" sudah ada`);
  return env.DB.prepare('INSERT INTO users (username, password_hash, role, created_at) VALUES (?, ?, ?, ?) RETURNING id, username, role, active')
    .bind(username, await hashPassword(password), role, Date.now()).first();
}

async function adminCount(env, excludeId) {
  const r = await env.DB.prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin' AND active = 1 AND id != ?").bind(excludeId).first();
  return r.n;
}

/** actorId = id admin yang melakukan perubahan (untuk mencegah mengunci diri sendiri). */
export async function updateUser(env, idOrName, body, actorId = null) {
  const u = await findUser(env, idOrName);
  const sets = [];
  const args = [];
  const stmts = [];
  if (body.password !== undefined && body.password !== '') {
    validatePassword(body.password);
    sets.push('password_hash = ?', 'failed_logins = 0', 'locked_until = 0');
    args.push(await hashPassword(body.password));
    stmts.push(env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(u.id));
  }
  if (body.role !== undefined) {
    const role = body.role === 'admin' ? 'admin' : 'user';
    if (role !== u.role && role === 'user' && (await adminCount(env, u.id)) === 0) throw bad('Harus ada minimal 1 admin aktif');
    if (role !== u.role && u.id === actorId) throw bad('Tidak bisa mengubah role akun sendiri');
    sets.push('role = ?'); args.push(role);
  }
  if (body.active !== undefined) {
    const active = body.active ? 1 : 0;
    if (!active && u.id === actorId) throw bad('Tidak bisa menonaktifkan akun sendiri');
    if (!active && u.role === 'admin' && (await adminCount(env, u.id)) === 0) throw bad('Harus ada minimal 1 admin aktif');
    sets.push('active = ?'); args.push(active);
    if (!active) stmts.push(env.DB.prepare('DELETE FROM sessions WHERE user_id = ?').bind(u.id));
  }
  if (!sets.length) return u;
  await env.DB.batch([env.DB.prepare(`UPDATE users SET ${sets.join(', ')} WHERE id = ?`).bind(...args, u.id), ...stmts]);
  const { password_hash, ...rest } = await findUser(env, u.id);
  return rest;
}

export async function deleteUser(env, idOrName, actorId = null) {
  const u = await findUser(env, idOrName);
  if (u.id === actorId) throw bad('Tidak bisa menghapus akun sendiri');
  if (u.role === 'admin' && (await adminCount(env, u.id)) === 0) throw bad('Admin terakhir tidak bisa dihapus');
  await env.DB.prepare('DELETE FROM users WHERE id = ?').bind(u.id).run();
  return { username: u.username };
}

// ======================= PENGATURAN =======================

export const SETTING_KEYS = ['store_name', 'announcement', 'pricelist', 'reseller_note'];

export async function getSettings(env) {
  const { results } = await env.DB.prepare('SELECT key, value FROM settings').all();
  const out = Object.fromEntries(SETTING_KEYS.map((k) => [k, '']));
  for (const r of results) if (SETTING_KEYS.includes(r.key)) out[r.key] = r.value;
  return out;
}

export async function saveSettings(env, body) {
  const stmts = [];
  for (const k of SETTING_KEYS) {
    if (body[k] !== undefined) {
      stmts.push(env.DB.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
        .bind(k, str(body[k], k === 'store_name' ? 60 : 20000)));
    }
  }
  if (stmts.length) await env.DB.batch(stmts);
  return getSettings(env);
}

export async function userCount(env) {
  return (await env.DB.prepare('SELECT COUNT(*) AS n FROM users').first()).n;
}
