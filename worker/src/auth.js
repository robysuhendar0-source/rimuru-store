import { HttpError, bytesToB64, b64ToBytes } from './util.js';

// PBKDF2-SHA256. 10.000 iterasi menjaga waktu CPU di bawah batas paket gratis
// Workers (10 ms/request). Jumlah iterasi disimpan di hash, jadi bisa dinaikkan nanti.
const ITERATIONS = 10000;
const enc = new TextEncoder();

async function pbkdf2(password, salt, iterations) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256);
  return new Uint8Array(bits);
}

function safeEqual(a, b) {
  if (a.length !== b.length) return false;
  let diff = 0;
  for (let i = 0; i < a.length; i++) diff |= a[i] ^ b[i];
  return diff === 0;
}

export async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await pbkdf2(password, salt, ITERATIONS);
  return `pbkdf2$${ITERATIONS}$${bytesToB64(salt)}$${bytesToB64(hash)}`;
}

// Hash lama dari Google Apps Script: base64(SHA-256(password)), disimpan sebagai "legacy$<hash>".
async function legacyHash(password) {
  return bytesToB64(await crypto.subtle.digest('SHA-256', enc.encode(password)));
}

/** @returns {{ok: boolean, rehash: boolean}} */
export async function verifyPassword(password, stored) {
  if (!stored) return { ok: false, rehash: false };
  if (stored.startsWith('pbkdf2$')) {
    const [, iter, saltB64, hashB64] = stored.split('$');
    const hash = await pbkdf2(password, b64ToBytes(saltB64), Number(iter));
    const ok = safeEqual(hash, b64ToBytes(hashB64));
    return { ok, rehash: ok && Number(iter) !== ITERATIONS };
  }
  const legacy = stored.startsWith('legacy$') ? stored.slice(7) : stored;
  const ok = safeEqual(enc.encode(await legacyHash(password)), enc.encode(legacy));
  return { ok, rehash: ok };
}

export async function sha256Hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', enc.encode(text));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function randomToken() {
  return [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export function validatePassword(pw) {
  if (typeof pw !== 'string' || pw.length < 4) throw new HttpError(400, 'Password minimal 4 karakter');
  if (pw.length > 128) throw new HttpError(400, 'Password terlalu panjang');
}

export function validateUsername(name) {
  if (!/^[A-Za-z0-9_.-]{3,32}$/.test(name || '')) {
    throw new HttpError(400, 'Username 3-32 karakter: huruf, angka, titik, _ atau -');
  }
}

export async function createSession(env, userId) {
  const token = randomToken();
  const now = Date.now();
  const hours = Number(env.SESSION_HOURS) || 12;
  await env.DB.prepare('INSERT INTO sessions (token_hash, user_id, expires_at, created_at) VALUES (?, ?, ?, ?)')
    .bind(await sha256Hex(token), userId, now + hours * 3600 * 1000, now)
    .run();
  return token;
}

export function bearer(req) {
  const h = req.headers.get('authorization') || '';
  return h.startsWith('Bearer ') ? h.slice(7).trim() : '';
}

export async function getSessionUser(req, env) {
  const token = bearer(req);
  if (!token) return null;
  const row = await env.DB.prepare(
    `SELECT u.id, u.username, u.role, u.active, s.expires_at
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ?`,
  ).bind(await sha256Hex(token)).first();
  if (!row || !row.active || row.expires_at < Date.now()) return null;
  return { id: row.id, username: row.username, role: row.role };
}

export async function requireUser(req, env) {
  const user = await getSessionUser(req, env);
  if (!user) throw new HttpError(401, 'Sesi habis, silakan login ulang');
  return user;
}

export async function requireAdmin(req, env) {
  const user = await requireUser(req, env);
  if (user.role !== 'admin') throw new HttpError(403, 'Khusus admin');
  return user;
}
