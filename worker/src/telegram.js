import { escapeHtml as h, fmtWib, rupiah, json, HttpError, periodLabel, monthRange } from './util.js';
import { sha256Hex } from './auth.js';
import * as S from './services.js';

// ======================= API dasar =======================

const notifToken = (env) => env.TG_NOTIF_BOT_TOKEN || env.TG_ADMIN_BOT_TOKEN;
const notifChat = (env) => env.TG_NOTIF_CHAT_ID || adminIds(env)[0];

export function adminIds(env) {
  return String(env.TG_ADMIN_IDS || '').split(',').map((s) => s.trim()).filter(Boolean);
}

// Bisa diganti lewat var TG_API_BASE (hanya untuk pengujian lokal dengan server tiruan)
let apiBase = 'https://api.telegram.org';
export function configureTelegram(env) {
  apiBase = env.TG_API_BASE || 'https://api.telegram.org';
}

export async function tg(token, method, payload) {
  if (!token) return { ok: false, description: 'Token bot belum diatur' };
  const isForm = payload instanceof FormData;
  let res;
  try {
    res = await fetch(`${apiBase}/bot${token}/${method}`, {
      method: 'POST',
      headers: isForm ? undefined : { 'content-type': 'application/json' },
      body: isForm ? payload : JSON.stringify(payload),
    });
  } catch (e) {
    console.error('Telegram', method, e.message);
    return { ok: false, description: 'Tidak bisa menghubungi Telegram' };
  }
  const data = await res.json().catch(() => ({ ok: false, description: `HTTP ${res.status}` }));
  if (!data.ok) console.error('Telegram', method, data.description);
  return data;
}

export async function webhookSecret(env) {
  return (await sha256Hex('autowork-webhook:' + (env.TG_ADMIN_BOT_TOKEN || ''))).slice(0, 48);
}

// ======================= NOTIFIKASI =======================

function saleCaption(sale) {
  const who = sale.role === 'admin' ? 'Admin' : 'Reseller';
  if (sale.source === 'inject') {
    const amounts = [
      sale.inject_silver !== null && sale.inject_silver !== undefined ? `Silver: <code>${sale.inject_silver}</code>` : '',
      sale.inject_gold !== null && sale.inject_gold !== undefined ? `Gold: <code>${sale.inject_gold}</code>` : '',
      sale.inject_exp !== null && sale.inject_exp !== undefined ? `EXP: <code>${sale.inject_exp}</code>` : '',
    ].filter(Boolean).join(' • ');
    return [
      '💎 <b>INJECT CURRENCY BERHASIL</b>',
      '',
      `👤 ${who}: <code>${h(sale.buyer)}</code>`,
      `💰 Harga: <code>${rupiah(sale.price)}</code>`,
      `🕒 Waktu: <code>${fmtWib(sale.sold_at)} WIB</code>`,
      `🎯 Target: <code>${h(sale.email)}|${h(sale.password)}</code>`,
      `✨ Hasil: ${amounts || '-'}`,
    ].join('\n');
  }
  return [
    '🚀 <b>TRANSAKSI BERHASIL</b>',
    '',
    `👤 ${who}: <code>${h(sale.buyer)}</code>`,
    `📦 Paket: <code>${h(sale.package_name)}</code>`,
    `💰 Harga: <code>${rupiah(sale.price)}</code>`,
    `🕒 Waktu: <code>${fmtWib(sale.sold_at)} WIB</code>`,
    `🔑 Akun: <code>${h(sale.email)}|${h(sale.password)}</code>`,
    sale.source === 'telegram' ? '\n🛠️ <i>Generate via bot admin</i>' : '',
  ].join('\n');
}

export async function notifySale(env, sale, proof) {
  const chat = notifChat(env);
  if (!chat) return;
  if (proof) {
    const form = new FormData();
    form.append('chat_id', chat);
    form.append('caption', saleCaption(sale));
    form.append('parse_mode', 'HTML');
    const ext = proof.mime.split('/')[1].replace('jpeg', 'jpg');
    form.append('photo', new Blob([proof.bytes], { type: proof.mime }), `bukti_${sale.buyer}.${ext}`);
    const r = await tg(notifToken(env), 'sendPhoto', form);
    if (r.ok) return;
  }
  await tg(notifToken(env), 'sendMessage', { chat_id: chat, text: saleCaption(sale), parse_mode: 'HTML' });
}

/** Kirim laporan bulanan (ringkasan + file CSV transaksi) ke chat notifikasi. */
export async function sendMonthlyReport(env, y, m) {
  const chat = notifChat(env);
  const period = `${y}-${String(m).padStart(2, '0')}`;
  const label = periodLabel(period);
  const sum = await S.computeMonth(env, y, m);
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO monthly_revenue (period, label, total, count, admin_total, reseller_total, reported_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(period) DO UPDATE SET total = excluded.total, count = excluded.count, admin_total = excluded.admin_total,
       reseller_total = excluded.reseller_total, reported_at = excluded.reported_at`,
  ).bind(period, label, sum.total, sum.count, sum.admin_total, sum.reseller_total, now, now).run();
  if (!chat) return { period, ...sum, sent: false };

  const [start, end] = monthRange(y, m);
  const { results } = await env.DB.prepare('SELECT * FROM archive_sold WHERE sold_at >= ? AND sold_at < ? ORDER BY sold_at')
    .bind(start, end).all();
  const csv = ['waktu_wib,user,role,paket,email,password,harga']
    .concat(results.map((r) => [fmtWib(r.sold_at), r.buyer, r.role, r.package_name, r.email, r.password, r.price]
      .map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')))
    .join('\n');

  const caption = [
    '📊 <b>LAPORAN BULANAN</b>',
    `📅 Bulan: <b>${h(label)}</b>`,
    `📦 Terjual: <b>${sum.count} akun</b>`,
    '',
    `• Admin: <code>${rupiah(sum.admin_total)}</code>`,
    `• Reseller: <code>${rupiah(sum.reseller_total)}</code>`,
    `🔥 <b>TOTAL: ${rupiah(sum.total)}</b>`,
  ].join('\n');

  const form = new FormData();
  form.append('chat_id', chat);
  form.append('caption', caption);
  form.append('parse_mode', 'HTML');
  form.append('document', new Blob([csv], { type: 'text/csv' }), `Laporan_${period}.csv`);
  const r = await tg(notifToken(env), 'sendDocument', form);
  return { period, ...sum, sent: !!r.ok };
}

// ======================= SETUP WEBHOOK =======================

export const BOT_COMMANDS = [
  { command: 'menu', description: 'Menu utama' },
  { command: 'stok', description: 'Cek stok per paket' },
  { command: 'stats', description: 'Statistik penjualan' },
  { command: 'cari', description: 'Cari akun: /cari email' },
  { command: 'adduser', description: '/adduser nama password [admin]' },
  { command: 'deluser', description: '/deluser nama' },
  { command: 'resetpass', description: '/resetpass nama passwordbaru' },
  { command: 'help', description: 'Daftar semua perintah' },
];

export async function setupWebhook(env, origin) {
  if (!env.TG_ADMIN_BOT_TOKEN) throw new HttpError(400, 'Secret TG_ADMIN_BOT_TOKEN belum diatur');
  const url = `${origin}/telegram/webhook`;
  const hook = await tg(env.TG_ADMIN_BOT_TOKEN, 'setWebhook', {
    url, secret_token: await webhookSecret(env), allowed_updates: ['message', 'callback_query'], drop_pending_updates: true,
  });
  await tg(env.TG_ADMIN_BOT_TOKEN, 'setMyCommands', { commands: BOT_COMMANDS });
  const info = await tg(env.TG_ADMIN_BOT_TOKEN, 'getWebhookInfo', {});
  return { ok: !!hook.ok, url, message: hook.description, info: info.result };
}

export async function telegramStatus(env) {
  const out = { adminBot: null, notifBot: null, webhook: null, adminIds: adminIds(env).length, notifChat: !!notifChat(env) };
  if (env.TG_ADMIN_BOT_TOKEN) {
    out.adminBot = (await tg(env.TG_ADMIN_BOT_TOKEN, 'getMe', {})).result?.username || 'token salah';
    out.webhook = (await tg(env.TG_ADMIN_BOT_TOKEN, 'getWebhookInfo', {})).result || null;
  }
  if (notifToken(env)) out.notifBot = (await tg(notifToken(env), 'getMe', {})).result?.username || 'token salah';
  return out;
}

// ======================= BOT ADMIN =======================

export async function handleTelegram(req, env) {
  if (req.method !== 'POST') return new Response('Method not allowed', { status: 405 });
  if (req.headers.get('x-telegram-bot-api-secret-token') !== (await webhookSecret(env))) {
    return new Response('Unauthorized', { status: 401 });
  }
  const update = await req.json().catch(() => null);
  try {
    if (update) await processUpdate(env, update);
  } catch (e) {
    console.error('Bot error', e);
    const chatId = update?.message?.chat?.id ?? update?.callback_query?.message?.chat?.id;
    if (chatId) await send(env, chatId, `❌ ${h(e.message || 'Terjadi kesalahan')}`);
  }
  // Selalu 200 supaya Telegram tidak mengirim ulang update yang sama
  return json({ ok: true });
}

function send(env, chatId, text, markup) {
  return tg(env.TG_ADMIN_BOT_TOKEN, 'sendMessage', {
    chat_id: chatId, text, parse_mode: 'HTML', disable_web_page_preview: true, ...(markup ? { reply_markup: markup } : {}),
  });
}

const MENU = {
  inline_keyboard: [
    [{ text: '📦 Cek Stok', callback_data: 'stok' }, { text: '📊 Statistik', callback_data: 'stats' }],
    [{ text: '👥 Stats User', callback_data: 'ustats' }, { text: '🕒 Histori', callback_data: 'hist' }],
    [{ text: '👤 List User', callback_data: 'users' }, { text: '🏷️ Paket & Harga', callback_data: 'pkgs' }],
    [{ text: '➕ Tambah Stok', callback_data: 'addmenu' }, { text: '🚀 Generate', callback_data: 'genmenu' }],
  ],
};

const HELP = [
  '📖 <b>DAFTAR PERINTAH</b>',
  '',
  '<b>Umum</b>',
  '/menu – menu tombol',
  '/stok – stok per paket',
  '/stats – statistik penjualan',
  '/cari email – cari akun di stok & riwayat',
  '/hapusstok email – hapus akun dari stok',
  '',
  '<b>User</b>',
  '/adduser nama password [admin]',
  '/deluser nama',
  '/resetpass nama passwordbaru',
  '/role nama admin|user',
  '/blokir nama  •  /aktifkan nama',
  '',
  '<b>Paket</b>  (pakai tanda | sebagai pemisah)',
  '/addpaket Nama Paket | harga [| harga_admin]',
  '/harga Nama Paket | harga [| harga_admin]',
  '/delpaket Nama Paket',
  '/paketoff Nama Paket  •  /paketon Nama Paket',
  '',
  '<b>Tambah stok</b>: tekan ➕ Tambah Stok, pilih paket, lalu <i>balas</i> pesan bot dengan daftar <code>email|password</code> (satu per baris).',
].join('\n');

async function botActor(env) {
  // Penjualan dari bot dicatat atas nama admin aktif pertama
  const u = await env.DB.prepare("SELECT id, username, role FROM users WHERE role = 'admin' AND active = 1 ORDER BY id LIMIT 1").first();
  if (!u) throw new Error('Belum ada user admin di database');
  return u;
}

function pkgKeyboard(pkgs, prefix) {
  const rows = [];
  for (let i = 0; i < pkgs.length; i += 2) {
    rows.push(pkgs.slice(i, i + 2).map((p) => ({ text: `${p.name} (${p.stock})`, callback_data: `${prefix}:${p.id}` })));
  }
  return { inline_keyboard: rows };
}

async function stockText(env) {
  const pkgs = await S.listPackages(env, { includeInactive: true });
  const total = pkgs.reduce((a, p) => a + p.stock, 0);
  return ['📦 <b>STOK READY</b>', '']
    .concat(pkgs.map((p) => `${p.stock > 0 ? '✅' : '❌'} ${h(p.name)}: <b>${p.stock}</b>${p.active ? '' : ' <i>(nonaktif)</i>'}`))
    .concat(['', `Total: <b>${total}</b>`]).join('\n');
}

async function statsText(env) {
  const s = await S.globalStats(env);
  return [
    '📊 <b>STATISTIK GLOBAL</b>',
    '━━━━━━━━━━━━━━',
    `💰 Omset total: <b>${rupiah(s.revenue)}</b>`,
    `  • Admin: ${rupiah(s.admin_revenue)}`,
    `  • Reseller: ${rupiah(s.reseller_revenue)}`,
    `✅ Terjual: <b>${s.sold} akun</b>`,
    `📅 Hari ini: <b>${s.today.sold} akun</b> (${rupiah(s.today.revenue)})`,
    `📦 Sisa stok: <b>${s.stock}</b>`,
  ].join('\n');
}

async function userStatsText(env) {
  const s = await S.globalStats(env);
  if (!s.byUser.length) return '👥 Belum ada data penjualan.';
  return ['👥 <b>PERFORMA USER</b>', '━━━━━━━━━━━━━━']
    .concat(s.byUser.map((u) => `• <b>${h(u.user)}</b>${u.role === 'admin' ? ' (admin)' : ''}\n  └ ${u.sold} akun • ${rupiah(u.revenue)}`))
    .join('\n');
}

async function historyText(env) {
  const r = await S.listSales(env, { limit: 10 });
  if (!r.items.length) return '🕒 Belum ada riwayat transaksi.';
  return ['🕒 <b>10 TRANSAKSI TERAKHIR</b>', '━━━━━━━━━━━━━━']
    .concat(r.items.map((x) => `• ${fmtWib(x.sold_at)}\n  └ ${h(x.buyer)} | ${h(x.package_name)} | ${rupiah(x.price)}`))
    .join('\n');
}

async function usersText(env) {
  const users = await S.listUsers(env);
  return [`👤 <b>DAFTAR USER</b> (${users.length})`, '']
    .concat(users.map((u) => `${u.active ? '🟢' : '🔴'} <code>${h(u.username)}</code>${u.role === 'admin' ? ' 👑' : ''} — ${u.sold} akun`))
    .join('\n');
}

async function packagesText(env) {
  const pkgs = await S.listPackages(env, { includeInactive: true });
  return ['🏷️ <b>PAKET & HARGA</b>', '']
    .concat(pkgs.map((p) => `${p.active ? '🟢' : '🔴'} <b>${h(p.name)}</b>\n  └ Reseller ${rupiah(p.price)} • Admin ${rupiah(S.adminPrice(p))} • Stok ${p.stock}`))
    .concat(['', 'Ubah harga: <code>/harga Nama Paket | 25000</code>']).join('\n');
}

function splitPipe(s) {
  return s.split('|').map((x) => x.trim());
}

async function handleCommand(env, chatId, text) {
  const [rawCmd, ...rest] = text.trim().split(/\s+/);
  const cmd = rawCmd.toLowerCase().replace(/@\w+$/, '');
  const argText = text.trim().slice(rawCmd.length).trim();

  switch (cmd) {
    case '/start':
    case '/menu': {
      const settings = await S.getSettings(env);
      return send(env, chatId, `💠 <b>${h(settings.store_name)} — PANEL ADMIN</b>\nPilih menu di bawah:`, MENU);
    }
    case '/help': return send(env, chatId, HELP);
    case '/stok': return send(env, chatId, await stockText(env));
    case '/stats': return send(env, chatId, await statsText(env));
    case '/cari': {
      const r = await S.findAccount(env, argText);
      const lines = [`🔎 Hasil untuk <code>${h(argText)}</code>`, ''];
      r.stock.forEach((a) => lines.push(`📦 STOK ${h(a.package_name)}: <code>${h(a.email)}|${h(a.password)}</code>`));
      r.sold.forEach((a) => lines.push(`✅ TERJUAL ${h(a.package_name)} ke ${h(a.buyer)} (${fmtWib(a.sold_at)}): <code>${h(a.email)}|${h(a.password)}</code>`));
      if (!r.stock.length && !r.sold.length) lines.push('Tidak ditemukan.');
      return send(env, chatId, lines.join('\n'));
    }
    case '/hapusstok': {
      const r = await S.deleteStockByEmail(env, argText);
      return send(env, chatId, r.deleted ? `🗑️ ${r.deleted} akun dihapus dari stok.` : 'Akun tidak ada di stok.');
    }
    case '/adduser': {
      if (rest.length < 2) return send(env, chatId, 'Format: <code>/adduser nama password [admin]</code>');
      const u = await S.createUser(env, { username: rest[0], password: rest[1], role: rest[2] });
      return send(env, chatId, `✅ User <code>${h(u.username)}</code> (${u.role}) berhasil dibuat.`);
    }
    case '/deluser': {
      if (!rest[0]) return send(env, chatId, 'Format: <code>/deluser nama</code>');
      const r = await S.deleteUser(env, rest[0]);
      return send(env, chatId, `🗑️ User <code>${h(r.username)}</code> dihapus.`);
    }
    case '/resetpass': {
      if (rest.length < 2) return send(env, chatId, 'Format: <code>/resetpass nama passwordbaru</code>');
      const u = await S.updateUser(env, rest[0], { password: rest[1] });
      return send(env, chatId, `🔐 Password <code>${h(u.username)}</code> diganti. Sesi login lamanya dihapus.`);
    }
    case '/role': {
      if (rest.length < 2) return send(env, chatId, 'Format: <code>/role nama admin|user</code>');
      const u = await S.updateUser(env, rest[0], { role: rest[1].toLowerCase() });
      return send(env, chatId, `✅ Role <code>${h(u.username)}</code> sekarang <b>${u.role}</b>.`);
    }
    case '/blokir':
    case '/aktifkan': {
      if (!rest[0]) return send(env, chatId, `Format: <code>${cmd} nama</code>`);
      const u = await S.updateUser(env, rest[0], { active: cmd === '/aktifkan' });
      return send(env, chatId, `✅ <code>${h(u.username)}</code> sekarang ${u.active ? '🟢 aktif' : '🔴 diblokir'}.`);
    }
    case '/addpaket':
    case '/harga': {
      const [name, price, priceAdmin] = splitPipe(argText);
      if (!name || !price) return send(env, chatId, `Format: <code>${cmd} Nama Paket | harga [| harga_admin]</code>`);
      const body = { name, price, ...(priceAdmin !== undefined ? { price_admin: priceAdmin } : {}) };
      let p;
      if (cmd === '/addpaket') p = await S.createPackage(env, body);
      else {
        const existing = await S.findPackageByName(env, name);
        if (!existing) return send(env, chatId, `Paket "${h(name)}" tidak ditemukan.`);
        p = await S.updatePackage(env, existing.id, { price: body.price, ...(body.price_admin !== undefined ? { price_admin: body.price_admin } : {}) });
      }
      return send(env, chatId, `✅ <b>${h(p.name)}</b>: reseller ${rupiah(p.price)} • admin ${rupiah(S.adminPrice(p))}`);
    }
    case '/delpaket':
    case '/paketon':
    case '/paketoff': {
      const p = await S.findPackageByName(env, argText);
      if (!p) return send(env, chatId, `Paket "${h(argText)}" tidak ditemukan.`);
      if (cmd === '/delpaket') { await S.deletePackage(env, p.id); return send(env, chatId, `🗑️ Paket <b>${h(p.name)}</b> dihapus.`); }
      await S.updatePackage(env, p.id, { active: cmd === '/paketon' });
      return send(env, chatId, `✅ Paket <b>${h(p.name)}</b> ${cmd === '/paketon' ? 'diaktifkan' : 'dinonaktifkan'}.`);
    }
    default:
      if (cmd.startsWith('/')) return send(env, chatId, '❓ Perintah tidak dikenal. Ketik /help');
  }
}

async function handleCallback(env, chatId, data) {
  const [action, arg] = data.split(':');
  switch (action) {
    case 'stok': return send(env, chatId, await stockText(env));
    case 'stats': return send(env, chatId, await statsText(env));
    case 'ustats': return send(env, chatId, await userStatsText(env));
    case 'hist': return send(env, chatId, await historyText(env));
    case 'users': return send(env, chatId, await usersText(env));
    case 'pkgs': return send(env, chatId, await packagesText(env));
    case 'genmenu':
      return send(env, chatId, '🚀 <b>Pilih paket untuk generate:</b>', pkgKeyboard(await S.listPackages(env), 'gen'));
    case 'addmenu':
      return send(env, chatId, '➕ <b>Pilih paket untuk tambah stok:</b>', pkgKeyboard(await S.listPackages(env, { includeInactive: true }), 'add'));
    case 'gen': {
      const actor = await botActor(env);
      const sale = await S.generateFor(env, actor, arg, 'telegram');
      await notifySale(env, sale, null);
      return send(env, chatId, `✅ <b>GENERATE BERHASIL</b>\n📦 ${h(sale.package_name)}\n🔑 <code>${h(sale.email)}|${h(sale.password)}</code>`);
    }
    case 'add': {
      const p = await S.getPackage(env, arg);
      return send(env, chatId,
        `📝 <b>BALAS PESAN INI</b> dengan daftar akun, format:\n<code>email|password</code>\n(satu akun per baris)\n\n📦 Paket: ${h(p.name)} [#${p.id}]`,
        { force_reply: true, input_field_placeholder: 'email|password' });
    }
  }
}

async function processUpdate(env, update) {
  const msg = update.message;
  const cb = update.callback_query;
  const from = String((msg || cb)?.from?.id ?? '');
  const chatId = msg?.chat?.id ?? cb?.message?.chat?.id;
  if (!chatId) return;

  if (!adminIds(env).includes(from)) {
    if (cb) await tg(env.TG_ADMIN_BOT_TOKEN, 'answerCallbackQuery', { callback_query_id: cb.id, text: 'Akses ditolak' });
    else await send(env, chatId, `❌ Akses ditolak.\nID Telegram kamu: <code>${h(from)}</code>`);
    return;
  }

  if (cb) {
    await tg(env.TG_ADMIN_BOT_TOKEN, 'answerCallbackQuery', { callback_query_id: cb.id });
    return handleCallback(env, chatId, cb.data || '');
  }

  // Balasan untuk "Tambah Stok"
  const replied = msg.reply_to_message?.text || '';
  const m = /📦 Paket: .*\[#(\d+)\]/.exec(replied);
  if (m && msg.text) {
    const r = await S.addStock(env, m[1], msg.text);
    return send(env, chatId, [
      `➕ <b>${r.added} akun</b> ditambahkan ke <b>${h(r.package)}</b>.`,
      r.duplicates ? `⚠️ ${r.duplicates} dilewati (sudah ada di stok / dobel).` : '',
      r.invalid ? `⚠️ ${r.invalid} baris formatnya salah.` : '',
      r.alreadySold ? `ℹ️ ${r.alreadySold} email pernah terjual sebelumnya.` : '',
    ].filter(Boolean).join('\n'));
  }

  if (msg.text) return handleCommand(env, chatId, msg.text);
}
