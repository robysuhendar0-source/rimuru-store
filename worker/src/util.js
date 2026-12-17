export class HttpError extends Error {
  constructor(status, message) {
    super(message);
    this.status = status;
  }
}

export const bad = (msg) => new HttpError(400, msg);

export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', ...headers },
  });
}

export async function readJson(req) {
  try {
    const text = await req.text();
    return text ? JSON.parse(text) : {};
  } catch {
    throw bad('Body JSON tidak valid');
  }
}

export function str(v, max = 200) {
  if (v === undefined || v === null) return '';
  return String(v).trim().slice(0, max);
}

export function int(v, def = null) {
  if (v === undefined || v === null || v === '') return def;
  const n = Number(v);
  return Number.isFinite(n) ? Math.trunc(n) : def;
}

export function escapeHtml(s) {
  return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
}

export function rupiah(n) {
  return 'Rp ' + Math.round(Number(n) || 0).toString().replace(/\B(?=(\d{3})+(?!\d))/g, '.');
}

// ---------- Waktu WIB (UTC+7) ----------
export const WIB_OFFSET_MS = 7 * 3600 * 1000;
export const MONTHS_ID = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember'];

export function wibParts(ts = Date.now()) {
  const d = new Date(ts + WIB_OFFSET_MS);
  return {
    y: d.getUTCFullYear(), m: d.getUTCMonth() + 1, d: d.getUTCDate(),
    H: d.getUTCHours(), M: d.getUTCMinutes(), S: d.getUTCSeconds(),
  };
}

const p2 = (n) => String(n).padStart(2, '0');

export function fmtWib(ts) {
  if (!ts) return '-';
  const t = wibParts(ts);
  return `${p2(t.d)}/${p2(t.m)}/${t.y} ${p2(t.H)}:${p2(t.M)}:${p2(t.S)}`;
}

// 'YYYY-MM-DD' (tanggal WIB) -> ms UTC awal hari itu di WIB
export function wibDateToMs(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(s || '');
  if (!m) return null;
  return Date.UTC(+m[1], +m[2] - 1, +m[3]) - WIB_OFFSET_MS;
}

export function wibTodayStart(ts = Date.now()) {
  const t = wibParts(ts);
  return Date.UTC(t.y, t.m - 1, t.d) - WIB_OFFSET_MS;
}

// Rentang [awal, akhir) satu bulan WIB dalam ms UTC
export function monthRange(y, m) {
  return [Date.UTC(y, m - 1, 1) - WIB_OFFSET_MS, Date.UTC(y, m, 1) - WIB_OFFSET_MS];
}

export function periodLabel(period) {
  const [y, m] = period.split('-').map(Number);
  return `${MONTHS_ID[m - 1]} ${y}`;
}

// ---------- Base64 ----------
export function bytesToB64(bytes) {
  let s = '';
  const arr = new Uint8Array(bytes);
  for (let i = 0; i < arr.length; i += 0x8000) s += String.fromCharCode(...arr.subarray(i, i + 0x8000));
  return btoa(s);
}

export function b64ToBytes(b64) {
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// data:image/jpeg;base64,.... -> { mime, bytes }
export function parseDataUrl(dataUrl, maxBytes = 5 * 1024 * 1024) {
  const m = /^data:(image\/(?:png|jpe?g|webp|gif));base64,([A-Za-z0-9+/=]+)$/.exec(dataUrl || '');
  if (!m) throw bad('Format bukti transfer tidak valid (harus gambar)');
  const bytes = b64ToBytes(m[2]);
  if (bytes.length > maxBytes) throw bad('Ukuran bukti transfer terlalu besar (maks 5 MB)');
  return { mime: m[1], bytes };
}
