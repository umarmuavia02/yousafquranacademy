'use strict';
// Offline tests: signature check, dedupe, OAuth exchange (mocked), auth on dashboard, XSS escaping.
const assert = require('assert');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { createApp, HL_PUBLIC_KEYS } = require('./app');

const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'mon-'));
const calls = [];
const fetchImpl = async (url, opts) => {
  calls.push({ url: String(url), body: opts?.body ? String(opts.body) : null });
  if (String(url).endsWith('/oauth/token')) {
    return { ok: true, status: 200, json: async () => ({ access_token: 'AT', refresh_token: 'RT', expires_in: 86400, locationId: 'LOC1', userType: 'Location', scope: 'contacts.readonly contacts.write calendars/events.readonly' }) };
  }
  return { ok: true, status: 200, json: async () => ({}) };
};
const app = createApp({ clientId: 'cid', clientSecret: 'sec', redirectUri: 'https://x.test/monitor/oauth/callback', dashboardPassword: 'pw', dataDir, keys: [publicKey], fetchImpl });
const srv = http.createServer(app.handler);

function req(method, p, { body, headers = {} } = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request({ port: srv.address().port, method, path: p, headers }, (res) => {
      let d = ''; res.on('data', (c) => (d += c)); res.on('end', () => resolve({ status: res.statusCode, body: d }));
    });
    r.on('error', reject); if (body) r.write(body); r.end();
  });
}
const basic = { Authorization: 'Basic ' + Buffer.from('u:pw').toString('base64') };

srv.listen(0, async () => {
  try {
    const payload = Buffer.from(JSON.stringify({ type: 'ContactCreate', webhookId: 'w1', locationId: 'LOC1', name: '<script>alert(1)</script>' }));
    const sig = crypto.sign(null, payload, privateKey).toString('base64');

    assert.strictEqual((await req('POST', '/monitor/webhook', { body: payload })).status, 401, 'unsigned rejected');
    assert.strictEqual((await req('POST', '/monitor/webhook', { body: payload, headers: { 'X-GHL-Signature': 'AAAA' } })).status, 401, 'bad sig rejected');
    const tampered = Buffer.from(payload.toString().replace('LOC1', 'LOC2'));
    assert.strictEqual((await req('POST', '/monitor/webhook', { body: tampered, headers: { 'X-GHL-Signature': sig } })).status, 401, 'tampered rejected');
    assert.strictEqual((await req('POST', '/monitor/webhook', { body: payload, headers: { 'X-GHL-Signature': sig } })).status, 200, 'valid accepted');
    assert.strictEqual((await req('POST', '/monitor/webhook', { body: payload, headers: { 'X-GHL-Signature': sig } })).body, 'duplicate', 'dedupe');

    assert.strictEqual((await req('GET', '/monitor')).status, 401, 'dashboard needs auth');
    assert.strictEqual((await req('GET', '/monitor/api/events', { headers: { Authorization: 'Basic ' + Buffer.from('u:no').toString('base64') } })).status, 401, 'wrong password');

    const cb = await req('GET', '/monitor/oauth/callback?code=abc');
    assert.strictEqual(cb.status, 200);
    const tokCall = calls.find((c) => c.url.endsWith('/oauth/token'));
    assert.ok(tokCall.body.includes('grant_type=authorization_code') && tokCall.body.includes('code=abc') && tokCall.body.includes('user_type=Location'), 'token exchange params');
    assert.ok(fs.statSync(path.join(dataDir, 'tokens.json')).mode & 0o600, 'tokens file written');
    assert.strictEqual(app.readTokens().LOC1.refreshToken, 'RT');

    const dash = await req('GET', '/monitor', { headers: basic });
    assert.strictEqual(dash.status, 200);
    assert.ok(!dash.body.includes('<script>alert(1)</script>'), 'payload is escaped');
    assert.ok(dash.body.includes('ContactCreate') && dash.body.includes('LOC1'));

    const chk = JSON.parse((await req('GET', '/monitor/api/check', { headers: basic })).body);
    assert.deepStrictEqual(chk, [{ locationId: 'LOC1', status: 200, ok: true }]);

    assert.strictEqual(HL_PUBLIC_KEYS.length, 2, 'both published keys loaded');
    assert.strictEqual((await req('GET', '/monitor/oauth/callback')).status, 400, 'missing code');
    console.log('ALL TESTS PASSED');
  } catch (e) { console.error('FAIL:', e.message); process.exitCode = 1; }
  srv.close();
});
