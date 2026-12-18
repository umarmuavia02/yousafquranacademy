'use strict';
// Sub-account Event Monitor: OAuth callback + verified webhook receiver + small dashboard.
// No third-party dependencies. Requires Node 18+.

const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const TOKEN_URL = 'https://services.leadconnectorhq.com/oauth/token';
const API_BASE = 'https://services.leadconnectorhq.com';
const MAX_BODY = 1024 * 1024; // 1 MB

// HighLevel publishes two Ed25519 public keys during the rotation on 2026-12-21 07:30 UTC.
// Accept either, as the docs advise. Remove the old key after the rotation.
const HL_PUBLIC_KEYS = [
  'MCowBQYDK2VwAyEAzhX2Zu2n99HuGVhwjXS13e9gkypdaI/p6YN8XLpFLOY=', // new
  'MCowBQYDK2VwAyEAi2HR1srL4o18O8BRa7gVJY7G7bupbN3H9AwJrHCDiOg=', // current
].map((b64) => crypto.createPublicKey({ key: Buffer.from(b64, 'base64'), format: 'der', type: 'spki' }));

function makeVerifier(keys) {
  return function verify(rawBody, signatureB64) {
    if (!signatureB64) return false;
    let sig;
    try { sig = Buffer.from(String(signatureB64), 'base64'); } catch { return false; }
    return keys.some((k) => {
      try { return crypto.verify(null, rawBody, k, sig); } catch { return false; }
    });
  };
}

function esc(v) {
  return String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
}

function safeEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function createApp(cfg) {
  const {
    clientId, clientSecret, redirectUri, dataDir, dashboardPassword,
    basePath = '/monitor', keys = HL_PUBLIC_KEYS, fetchImpl = fetch,
  } = cfg;
  const verify = makeVerifier(keys);
  fs.mkdirSync(dataDir, { recursive: true });
  const tokensFile = path.join(dataDir, 'tokens.json');
  const eventsFile = path.join(dataDir, 'events.jsonl');

  const readTokens = () => { try { return JSON.parse(fs.readFileSync(tokensFile, 'utf8')); } catch { return {}; } };
  const writeTokens = (t) => {
    const tmp = tokensFile + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(t, null, 2), { mode: 0o600 });
    fs.renameSync(tmp, tokensFile);
  };
  const seen = new Set();
  try {
    for (const line of fs.readFileSync(eventsFile, 'utf8').split('\n')) {
      if (!line) continue;
      const e = JSON.parse(line);
      if (e.webhookId) seen.add(e.webhookId);
    }
  } catch { /* first run */ }

  async function tokenRequest(params) {
    const body = new URLSearchParams({ client_id: clientId, client_secret: clientSecret, ...params });
    const res = await fetchImpl(TOKEN_URL, {
      method: 'POST',
      headers: { Accept: 'application/json', 'Content-Type': 'application/x-www-form-urlencoded' },
      body,
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`token endpoint ${res.status}: ${json.error_description || json.message || 'error'}`);
    return json;
  }

  function saveInstall(tok) {
    const all = readTokens();
    const key = tok.locationId || tok.companyId || 'unknown';
    all[key] = {
      locationId: tok.locationId || null,
      companyId: tok.companyId || null,
      userType: tok.userType || null,
      scope: tok.scope || '',
      accessToken: tok.access_token,
      refreshToken: tok.refresh_token, // the refresh token rotates on use: always store the newest one
      expiresAt: Date.now() + (Number(tok.expires_in) || 86400) * 1000,
      installedAt: all[key]?.installedAt || new Date().toISOString(),
    };
    writeTokens(all);
    return all[key];
  }

  async function getAccessToken(locationId) {
    const all = readTokens();
    const t = all[locationId];
    if (!t) throw new Error('no install for that location');
    if (t.expiresAt - Date.now() > 5 * 60 * 1000) return t.accessToken;
    const fresh = await tokenRequest({ grant_type: 'refresh_token', refresh_token: t.refreshToken, user_type: t.userType || 'Location', redirect_uri: redirectUri });
    return saveInstall({ ...fresh, locationId: fresh.locationId || t.locationId, companyId: fresh.companyId || t.companyId }).accessToken;
  }

  function authed(req) {
    if (!dashboardPassword) return false;
    const h = req.headers.authorization || '';
    if (!h.startsWith('Basic ')) return false;
    const [, pass = ''] = Buffer.from(h.slice(6), 'base64').toString().split(/:(.*)/s);
    return safeEqual(pass, dashboardPassword);
  }

  function send(res, code, body, type = 'text/html; charset=utf-8', extra = {}) {
    res.writeHead(code, { 'Content-Type': type, 'X-Content-Type-Options': 'nosniff', 'Referrer-Policy': 'no-referrer', 'Cache-Control': 'no-store', ...extra });
    res.end(body);
  }
  const needAuth = (res) => send(res, 401, 'Authentication required', 'text/plain', { 'WWW-Authenticate': 'Basic realm="Event Monitor"' });

  function readBody(req) {
    return new Promise((resolve, reject) => {
      const chunks = []; let n = 0;
      req.on('data', (c) => { n += c.length; if (n > MAX_BODY) { reject(new Error('too large')); req.destroy(); } else chunks.push(c); });
      req.on('end', () => resolve(Buffer.concat(chunks)));
      req.on('error', reject);
    });
  }

  function recentEvents(limit = 100) {
    try {
      const lines = fs.readFileSync(eventsFile, 'utf8').split('\n').filter(Boolean);
      return lines.slice(-limit).reverse().map((l) => JSON.parse(l));
    } catch { return []; }
  }

  function page(title, inner) {
    return `<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${esc(title)}</title>
<style>body{font:15px system-ui,sans-serif;margin:0;background:#0f1422;color:#e8ecf5}main{max-width:980px;margin:0 auto;padding:28px 20px}
h1{font-size:24px}h2{font-size:17px;margin-top:28px}table{width:100%;border-collapse:collapse;background:#171e33;border-radius:10px;overflow:hidden}
th,td{padding:9px 12px;text-align:left;border-bottom:1px solid #263050;vertical-align:top;word-break:break-word}th{color:#93a2c4;font-weight:600}
.pill{display:inline-block;padding:2px 9px;border-radius:99px;background:#1f3a66;color:#7db4ff;font-size:12px}.muted{color:#93a2c4}
pre{margin:0;white-space:pre-wrap;font-size:12px;color:#c9d3ec}.ok{color:#4cc38a}.bad{color:#ff7b7b}</style><main>${inner}</main>`;
  }

  async function handler(req, res) {
    const url = new URL(req.url, 'http://x');
    const p = url.pathname.replace(/\/+$/, '') || '/';
    try {
      if (req.method === 'GET' && p === `${basePath}/health`) return send(res, 200, 'ok', 'text/plain');

      // OAuth callback: HighLevel redirects here with ?code=
      if (req.method === 'GET' && p === `${basePath}/oauth/callback`) {
        const code = url.searchParams.get('code');
        if (!code) return send(res, 400, page('Missing code', '<h1>Missing authorization code</h1>'));
        const tok = await tokenRequest({ grant_type: 'authorization_code', code, user_type: 'Location', redirect_uri: redirectUri });
        const inst = saveInstall(tok);
        return send(res, 200, page('Installed', `<h1 class="ok">Installed</h1><p>Sub-account <b>${esc(inst.locationId)}</b> is connected.</p><p class="muted">Scopes: ${esc(inst.scope)}</p><p>Webhook events will now appear on the dashboard.</p>`));
      }

      // Webhook receiver: verify the Ed25519 signature over the raw body
      if (req.method === 'POST' && p === `${basePath}/webhook`) {
        const raw = await readBody(req);
        if (!verify(raw, req.headers['x-ghl-signature'])) return send(res, 401, 'invalid signature', 'text/plain');
        let ev;
        try { ev = JSON.parse(raw.toString('utf8')); } catch { return send(res, 400, 'bad json', 'text/plain'); }
        if (ev.webhookId && seen.has(ev.webhookId)) return send(res, 200, 'duplicate', 'text/plain');
        if (ev.webhookId) seen.add(ev.webhookId);
        fs.appendFileSync(eventsFile, JSON.stringify({ receivedAt: new Date().toISOString(), ...ev }) + '\n', { mode: 0o600 });
        return send(res, 200, 'ok', 'text/plain');
      }

      // Everything below needs the dashboard password
      if (p === basePath || p === `${basePath}/api/events` || p === `${basePath}/api/check`) {
        if (!dashboardPassword) return send(res, 503, 'Set DASHBOARD_PASSWORD to enable the dashboard', 'text/plain');
        if (!authed(req)) return needAuth(res);
      }

      if (req.method === 'GET' && p === `${basePath}/api/events`) {
        return send(res, 200, JSON.stringify(recentEvents(Number(url.searchParams.get('limit')) || 100)), 'application/json');
      }

      // Proves OAuth works: refreshes if needed and reads one contact from each installed sub-account
      if (req.method === 'GET' && p === `${basePath}/api/check`) {
        const out = [];
        for (const id of Object.keys(readTokens())) {
          try {
            const at = await getAccessToken(id);
            const r = await fetchImpl(`${API_BASE}/contacts/?locationId=${encodeURIComponent(id)}&limit=1`, { headers: { Authorization: `Bearer ${at}`, Version: '2021-07-28', Accept: 'application/json' } });
            out.push({ locationId: id, status: r.status, ok: r.ok });
          } catch (e) { out.push({ locationId: id, ok: false, error: String(e.message) }); }
        }
        return send(res, 200, JSON.stringify(out), 'application/json');
      }

      if (req.method === 'GET' && p === basePath) {
        const installs = Object.values(readTokens());
        const evs = recentEvents(100);
        const rows = evs.map((e) => `<tr><td>${esc(e.receivedAt)}</td><td><span class="pill">${esc(e.type)}</span></td><td>${esc(e.locationId || e.location?.id || '')}</td><td><pre>${esc(JSON.stringify(e, null, 1).slice(0, 700))}</pre></td></tr>`).join('');
        const inst = installs.map((i) => `<tr><td>${esc(i.locationId)}</td><td>${esc(i.userType)}</td><td class="muted">${esc(i.scope)}</td><td>${esc(i.installedAt)}</td></tr>`).join('');
        return send(res, 200, page('Event Monitor', `<h1>Sub-account Event Monitor</h1>
<h2>Installed sub-accounts (${installs.length})</h2><table><tr><th>Location</th><th>Type</th><th>Scopes</th><th>Installed</th></tr>${inst || '<tr><td colspan=4 class="muted">None yet. Install the app from the Marketplace install link.</td></tr>'}</table>
<h2>Recent events (${evs.length})</h2><table><tr><th>Received</th><th>Type</th><th>Location</th><th>Payload</th></tr>${rows || '<tr><td colspan=4 class="muted">No events yet. Create or edit a contact in the test sub-account.</td></tr>'}</table>
<p class="muted"><a style="color:#7db4ff" href="${esc(basePath)}/api/check">Run API check</a></p>`));
      }

      return send(res, 404, 'not found', 'text/plain');
    } catch (e) {
      console.error('request failed:', e.message);
      return send(res, 500, 'server error', 'text/plain');
    }
  }

  return { handler, verify, readTokens, getAccessToken };
}

module.exports = { createApp, makeVerifier, HL_PUBLIC_KEYS, esc };
