import { HttpError, bad, json, readJson, str, parseDataUrl, fmtWib } from './util.js';
import { verifyPassword, hashPassword, createSession, requireUser, requireAdmin, bearer, sha256Hex, validatePassword } from './auth.js';
import * as S from './services.js';
import { notifySale, sendMonthlyReport, setupWebhook, telegramStatus } from './telegram.js';
import { importRows } from './importer.js';

const MAX_FAILED = 5;
const LOCK_MS = 5 * 60 * 1000;

// Daftar route: [method, pola path, handler(ctx)]
const routes = [];
// auth: 'public' | 'user' | 'admin'
const route = (method, pattern, fn, auth = 'public') => {
  const keys = [];
  const re = new RegExp('^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '$');
  routes.push({ method, re, keys, fn, auth });
};

// ---------- Publik ----------
route('GET', '/api/public', async ({ env }) => {
  const settings = await S.getSettings(env);
  return { storeName: settings.store_name, needsSetup: (await S.userCount(env)) === 0 };
});

route('POST', '/api/setup', async ({ env, body }) => {
  if (!env.SETUP_KEY) throw bad('Secret SETUP_KEY belum diatur di Cloudflare');
  if ((await S.userCount(env)) > 0) throw bad('Setup sudah pernah dilakukan');
  if (str(body.setupKey) !== env.SETUP_KEY) throw new HttpError(403, 'Kode setup salah');
  const user = await S.createUser(env, { username: body.username, password: body.password, role: 'admin' });
  return { message: `Admin ${user.username} berhasil dibuat. Silakan login.` };
});

route('POST', '/api/login', async ({ env, body }) => {
  const username = str(body.username, 40);
  const password = typeof body.password === 'string' ? body.password : '';
  if (!username || !password) throw bad('Isi username dan password');
  const u = await env.DB.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE').bind(username).first();
  const now = Date.now();
  if (u && u.locked_until > now) {
    throw new HttpError(429, `Terlalu banyak percobaan gagal. Coba lagi ${Math.ceil((u.locked_until - now) / 60000)} menit lagi.`);
  }
  const check = u ? await verifyPassword(password, u.password_hash) : { ok: false };
  if (!u || !check.ok) {
    if (u) {
      const fails = u.failed_logins + 1;
      await env.DB.prepare('UPDATE users SET failed_logins = ?, locked_until = ? WHERE id = ?')
        .bind(fails >= MAX_FAILED ? 0 : fails, fails >= MAX_FAILED ? now + LOCK_MS : 0, u.id).run();
    }
    throw new HttpError(401, 'Username atau password salah');
  }
  if (!u.active) throw new HttpError(403, 'Akun kamu dinonaktifkan admin');
  // Upgrade hash lama (dari Google Sheet) ke PBKDF2 sekali saat login berhasil
  const newHash = check.rehash ? await hashPassword(password) : u.password_hash;
  await env.DB.prepare('UPDATE users SET failed_logins = 0, locked_until = 0, password_hash = ? WHERE id = ?').bind(newHash, u.id).run();
  const token = await createSession(env, u.id);
  return { token, user: { username: u.username, role: u.role } };
});

// ---------- User login ----------
route('POST', '/api/logout', async ({ env, req }) => {
  const t = bearer(req);
  if (t) await env.DB.prepare('DELETE FROM sessions WHERE token_hash = ?').bind(await sha256Hex(t)).run();
  return { ok: true };
});

route('GET', '/api/me', async ({ user }) => ({ user }), 'user');

route('GET', '/api/bootstrap', async ({ env, user }) => {
  const [packages, stats, settings] = await Promise.all([
    S.listPackages(env), S.userStats(env, user.username), S.getSettings(env),
  ]);
  return {
    user,
    settings,
    stats,
    injectPrice: S.injectPrice(user.role),
    packages: packages.map((p) => ({
      id: p.id, name: p.name, stock: p.stock,
      price: user.role === 'admin' ? S.adminPrice(p) : p.price,
    })),
  };
}, 'user');

route('POST', '/api/generate', async ({ env, ctx, user, body }) => {
  let proof = null;
  if (user.role !== 'admin') {
    if (!body.proof) throw bad('Bukti transfer wajib diupload!');
    proof = parseDataUrl(body.proof);
  } else if (body.proof) {
    proof = parseDataUrl(body.proof);
  }
  const sale = await S.generateFor(env, user, body.packageId, 'web');
  ctx.waitUntil(notifySale(env, sale, proof).catch((e) => console.error('notify', e)));
  return { sale: { ...sale, time: fmtWib(sale.sold_at) } };
}, 'user');

route('POST', '/api/inject', async ({ env, ctx, user, body }) => {
  let proof = null;
  if (user.role !== 'admin') {
    if (!body.proof) throw bad('Bukti transfer wajib diupload!');
    proof = parseDataUrl(body.proof);
  } else if (body.proof) {
    proof = parseDataUrl(body.proof);
  }
  const sale = await S.injectCurrency(env, user, body, 'web');
  ctx.waitUntil(notifySale(env, sale, proof).catch((e) => console.error('notify', e)));
  return { sale: { ...sale, time: fmtWib(sale.sold_at) } };
}, 'user');

route('GET', '/api/history', async ({ env, user, q }) => {
  return S.listSales(env, { user: user.username, source: q.get('source'), page: q.get('page'), limit: q.get('limit') || 30, q: q.get('q') });
}, 'user');

route('POST', '/api/change-password', async ({ env, user, body }) => {
  const u = await env.DB.prepare('SELECT password_hash FROM users WHERE id = ?').bind(user.id).first();
  if (!(await verifyPassword(body.oldPassword || '', u.password_hash)).ok) throw bad('Password lama salah');
  validatePassword(body.newPassword);
  await env.DB.prepare('UPDATE users SET password_hash = ? WHERE id = ?').bind(await hashPassword(body.newPassword), user.id).run();
  return { message: 'Password berhasil diganti' };
}, 'user');

// ---------- Admin ----------
const salesOpts = (q) => ({
  from: q.get('from'), to: q.get('to'), user: q.get('user'), pkg: q.get('package'), q: q.get('q'), source: q.get('source'),
  page: q.get('page'), limit: q.get('limit'),
});

route('GET', '/api/admin/stats', ({ env, q }) => S.globalStats(env, salesOpts(q)), 'admin');
route('GET', '/api/admin/sales', ({ env, q }) => S.listSales(env, salesOpts(q)), 'admin');
route('DELETE', '/api/admin/sales/:id', ({ env, p }) => S.deleteSale(env, p.id), 'admin');
route('POST', '/api/admin/sales/:id/restore', ({ env, p }) => S.restoreSale(env, p.id), 'admin');
route('GET', '/api/admin/search', ({ env, q }) => S.findAccount(env, q.get('q')), 'admin');

route('GET', '/api/admin/packages', ({ env }) => S.listPackages(env, { includeInactive: true }), 'admin');
route('POST', '/api/admin/packages', ({ env, body }) => S.createPackage(env, body), 'admin');
route('PUT', '/api/admin/packages/:id', ({ env, p, body }) => S.updatePackage(env, p.id, body), 'admin');
route('DELETE', '/api/admin/packages/:id', ({ env, p }) => S.deletePackage(env, p.id), 'admin');

route('GET', '/api/admin/stock', ({ env, q }) => S.listStock(env, {
  packageId: q.get('package'), q: q.get('q'), page: q.get('page'), limit: q.get('limit'),
}), 'admin');
route('POST', '/api/admin/stock', ({ env, body }) => S.addStock(env, body.packageId, body.text), 'admin');
route('PUT', '/api/admin/stock/:id', ({ env, p, body }) => S.updateStock(env, p.id, body), 'admin');
route('POST', '/api/admin/stock/delete', ({ env, body }) => S.deleteStock(env, body.ids), 'admin');

route('GET', '/api/admin/users', ({ env }) => S.listUsers(env), 'admin');
route('POST', '/api/admin/users', ({ env, body }) => S.createUser(env, body), 'admin');
route('PUT', '/api/admin/users/:id', ({ env, p, body, user }) => S.updateUser(env, p.id, body, user.id), 'admin');
route('DELETE', '/api/admin/users/:id', ({ env, p, user }) => S.deleteUser(env, p.id, user.id), 'admin');

route('GET', '/api/admin/monthly', ({ env }) => S.monthlyRevenue(env), 'admin');
route('POST', '/api/admin/monthly/send', async ({ env, body }) => {
  const m = /^(\d{4})-(\d{2})$/.exec(str(body.period));
  if (!m) throw bad('Format periode: YYYY-MM');
  return sendMonthlyReport(env, +m[1], +m[2]);
}, 'admin');

route('GET', '/api/admin/settings', ({ env }) => S.getSettings(env), 'admin');
route('PUT', '/api/admin/settings', ({ env, body }) => S.saveSettings(env, body), 'admin');

route('POST', '/api/admin/import', ({ env, body }) => importRows(env, body.type, body.rows, body.options || {}), 'admin');

route('GET', '/api/admin/telegram', ({ env }) => telegramStatus(env), 'admin');
route('POST', '/api/admin/telegram/setup', ({ env, url }) => setupWebhook(env, url.origin), 'admin');

export async function handleApi(req, env, ctx, url) {
  for (const r of routes) {
    if (r.method !== req.method) continue;
    const m = r.re.exec(url.pathname);
    if (!m) continue;
    const p = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
    let user = null;
    if (r.auth === 'admin') user = await requireAdmin(req, env);
    else if (r.auth === 'user') user = await requireUser(req, env);
    const body = ['POST', 'PUT', 'PATCH'].includes(req.method) ? await readJson(req) : {};
    const data = await r.fn({ req, env, ctx, url, q: url.searchParams, p, body, user });
    return json(data ?? { ok: true });
  }
  throw new HttpError(404, 'Endpoint tidak ditemukan');
}
