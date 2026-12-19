import { HttpError, bad, b64ToBytes, bytesToB64 } from './util.js';

// Endpoint game CarX. Bisa dioverride lewat env untuk pengujian lokal.
const AUTH_BASE = (env) => (env.CARX_AUTH_BASE || 'https://carx-id-prod.carx-online.com').replace(/\/+$/, '');
const STREET_BASE = (env) => (env.CARX_STREET_BASE || 'https://street-prod.carx-online.com').replace(/\/+$/, '');

const UA = 'UnityPlayer/6000.0.64f1 (UnityWebRequest/1.0, libcurl/8.10.1-DEV)';
const PROJECT = 'STREET';
const APP_VERSION = '1.25.0';

function randomHex(bytes = 16) {
  const arr = new Uint8Array(bytes);
  crypto.getRandomValues(arr);
  return [...arr].map((b) => b.toString(16).padStart(2, '0')).join('');
}

function makeDevice() {
  return { devId: crypto.randomUUID(), uniqId: randomHex(16) };
}

function baseHeaders(token = null, sessionId = null) {
  const headers = {
    'User-Agent': UA,
    Accept: 'application/json',
    'X-Unity-Version': '6000.0.64f1',
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
    headers['Content-Type'] = 'application/json; charset=UTF-8';
  } else {
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
  }
  if (sessionId) headers['X-SESSION-ID'] = sessionId;
  return headers;
}

function apiError(data) {
  const e = data && data.e;
  if (!e) return null;
  return e.status ? `[${e.status}] ${e.message || JSON.stringify(e)}` : (e.message || JSON.stringify(e));
}

async function requestJson(url, options, label) {
  let res;
  try {
    res = await fetch(url, { ...options, signal: AbortSignal.timeout(60000) });
  } catch (e) {
    throw new HttpError(502, `${label}: tidak bisa menghubungi server game (${e.message || 'network error'})`);
  }
  const data = await res.json().catch(() => null);
  if (!data) throw new HttpError(502, `${label}: respons server game tidak valid (HTTP ${res.status})`);
  const err = apiError(data);
  if (err) throw new HttpError(502, `${label} ditolak server: ${err}`);
  if (res.status !== 200 && res.status !== 201) throw new HttpError(502, `${label} gagal (HTTP ${res.status})`);
  return data;
}

function assertStreetSuccess(data, label) {
  if (!data || data.e != null || !data.d) {
    throw new HttpError(502, `${label}: respons server game tidak valid`);
  }
  return data.d;
}

async function login(env, email, password, device) {
  const body = new URLSearchParams({
    deviceId: device.devId,
    deviceUniqueId: device.uniqId,
    username: email,
    password,
    project: PROJECT,
  }).toString();
  const data = await requestJson(`${AUTH_BASE(env)}/api/auth/login`, {
    method: 'POST',
    headers: baseHeaders(),
    body,
  }, 'Login akun target');
  const d = data.d;
  if (!d || !d.token) throw new HttpError(502, 'Login akun target gagal: token tidak ditemukan');
  return { token: d.token, carxId: d.carxId || null };
}

async function createSession(env, token, device) {
  const data = await requestJson(`${STREET_BASE(env)}/str/v1/client/sessions`, {
    method: 'POST',
    headers: baseHeaders(token),
    body: JSON.stringify({ deviceId: device.devId, appVersion: APP_VERSION, os: 'ANDROID' }),
  }, 'Membuat sesi game');
  const sessionId = data.d?.session;
  if (!sessionId) throw new HttpError(502, 'Membuat sesi game gagal: session ID tidak ditemukan');
  return sessionId;
}

async function gunzip(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

async function gzip(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new CompressionStream('gzip'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}

/** Decode compressed_data dari server: base64 -> (header opsional) + gzip -> JSON. */
async function decodeProfile(raw) {
  const bytes = b64ToBytes(String(raw || '').replace(/\s+/g, ''));
  let start = 0;
  while (start + 1 < bytes.length && !(bytes[start] === 0x1f && bytes[start + 1] === 0x8b)) start++;
  if (start + 1 >= bytes.length) throw new HttpError(502, 'Gagal mendekode data profil dari server game');
  const header = bytes.slice(0, start);
  const jsonBytes = await gunzip(bytes.slice(start));
  let json;
  try {
    json = JSON.parse(new TextDecoder().decode(jsonBytes));
  } catch {
    throw new HttpError(502, 'Data profil dari server game tidak bisa dibaca');
  }
  return { json, header };
}

/** Encode profil kembali: header (opsional) + gzip(JSON) -> base64. */
async function encodeProfile(json, header) {
  const jsonBytes = new TextEncoder().encode(JSON.stringify(json));
  const gz = await gzip(jsonBytes);
  let prefix = header || new Uint8Array(0);
  // Header 4 byte berisi panjang JSON mentah (uint32 little-endian), hitung ulang setelah diubah.
  if (prefix.length === 4) {
    prefix = new Uint8Array(4);
    new DataView(prefix.buffer).setUint32(0, jsonBytes.length, true);
  }
  const out = new Uint8Array(prefix.length + gz.length);
  out.set(prefix, 0);
  out.set(gz, prefix.length);
  return bytesToB64(out);
}

async function fetchProfile(env, token, sessionId) {
  const data = await requestJson(`${STREET_BASE(env)}/str/v1/client/profiles`, {
    method: 'GET',
    headers: baseHeaders(token, sessionId),
  }, 'Mengambil profil target');
  const d = data.d || {};
  const compressed = d.data?.compressed_data || d.compressed_data;
  if (!compressed) throw new HttpError(502, 'Profil akun target tidak ditemukan');
  return decodeProfile(compressed);
}

async function saveProfile(env, token, sessionId, profile) {
  const compressed = await encodeProfile(profile.json, profile.header);
  const data = await requestJson(`${STREET_BASE(env)}/str/v1/client/profiles`, {
    method: 'POST',
    headers: baseHeaders(token, sessionId),
    body: JSON.stringify({ compressed_data: compressed }),
  }, 'Menyimpan profil target');
  return assertStreetSuccess(data, 'Menyimpan profil target');
}

/** Validasi angka opsional: kosong = null, selain itu harus bilangan bulat >= 0. */
export function parseAmount(value, label) {
  const v = String(value ?? '').trim();
  if (v === '') return null;
  if (!/^\d+$/.test(v)) throw bad(`${label} harus berupa angka bulat >= 0 atau dikosongkan`);
  const n = Number(v);
  if (!Number.isSafeInteger(n)) throw bad(`${label} terlalu besar`);
  return n;
}

/**
 * Inject currency (silver / gold / EXP) ke akun CarX target.
 * Mengembalikan data hasil inject setelah profil cloud berhasil di-overwrite.
 */
export async function injectCurrencyToGame(env, { email, password, silver, gold, exp }) {
  const device = makeDevice();
  const account = await login(env, email, password, device);
  const sessionId = await createSession(env, account.token, device);
  const profile = await fetchProfile(env, account.token, sessionId);

  const json = profile.json || {};
  json.resources = json.resources || {};
  if (silver !== null) json.resources.soft = { ...(json.resources.soft || {}), amount: silver };
  if (gold !== null) json.resources.hard = { ...(json.resources.hard || {}), amount: gold };
  if (exp !== null) json.resources.experience = { ...(json.resources.experience || {}), amount: exp };
  json.last_save_time = Math.floor(Date.now() / 1000);

  await saveProfile(env, account.token, sessionId, { ...profile, json });
  return { carxId: account.carxId, silver, gold, exp };
}
