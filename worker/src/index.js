import { HttpError, json, wibParts } from './util.js';
import { handleApi } from './api.js';
import { handleTelegram, sendMonthlyReport, configureTelegram } from './telegram.js';
import { previousMonth } from './services.js';

function corsHeaders(req, env) {
  const origin = req.headers.get('origin') || '';
  const allowed = String(env.ALLOWED_ORIGINS || '*').split(',').map((s) => s.trim()).filter(Boolean);
  const allow = allowed.includes('*') ? '*' : allowed.includes(origin) ? origin : allowed[0] || '';
  return {
    'access-control-allow-origin': allow,
    'access-control-allow-methods': 'GET, POST, PUT, DELETE, OPTIONS',
    'access-control-allow-headers': 'authorization, content-type',
    'access-control-max-age': '86400',
    vary: 'origin',
  };
}

function withCors(res, req, env) {
  const out = new Response(res.body, res);
  for (const [k, v] of Object.entries(corsHeaders(req, env))) out.headers.set(k, v);
  return out;
}

export default {
  async fetch(req, env, ctx) {
    configureTelegram(env);
    const url = new URL(req.url);
    if (url.pathname === '/telegram/webhook') return handleTelegram(req, env);
    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: corsHeaders(req, env) });

    let res;
    try {
      if (url.pathname.startsWith('/api/')) res = await handleApi(req, env, ctx, url);
      else if (url.pathname === '/') res = json({ ok: true, service: 'autowork-api' });
      else res = json({ error: 'Not found' }, 404);
    } catch (e) {
      if (e instanceof HttpError) res = json({ error: e.message }, e.status);
      else {
        console.error(e);
        res = json({ error: 'Server error: ' + (e.message || 'unknown') }, 500);
      }
    }
    return withCors(res, req, env);
  },

  // Cron harian 00:05 WIB
  async scheduled(event, env, ctx) {
    configureTelegram(env);
    ctx.waitUntil((async () => {
      await env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(Date.now()).run();
      if (wibParts(event.scheduledTime).d === 1) {
        const { y, m } = previousMonth(event.scheduledTime);
        const period = `${y}-${String(m).padStart(2, '0')}`;
        const done = await env.DB.prepare('SELECT reported_at FROM monthly_revenue WHERE period = ?').bind(period).first();
        if (!done?.reported_at) await sendMonthlyReport(env, y, m);
      }
    })());
  },
};
