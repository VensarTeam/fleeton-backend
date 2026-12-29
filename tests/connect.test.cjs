const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createHash } = require('node:crypto');
const database = require('../src/core/database/mssql.connection');
const connect = require('../src/modules/auth/connect.service');

test('Connect flow binds browser, state and PKCE; callback and completion cannot replay', async t => {
  const settings = { CONNECT_API_URL: 'https://connect.example/api', CONNECT_FRONTEND_URL: 'https://fleet.example',
    CONNECT_CALLBACK_URL: 'https://fleet.example/api/v1/connect/callback', CONNECT_PROJECT_SECRET: 'x'.repeat(40) };
  const previous = Object.fromEntries(Object.keys(settings).map(key => [key, process.env[key]]));
  Object.assign(process.env, settings);
  const originalPool = database.getMssqlPool, originalFetch = global.fetch;
  t.after(() => {
    database.getMssqlPool = originalPool; global.fetch = originalFetch;
    for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  });
  const userId = '11111111-1111-4111-8111-111111111111';
  const projectSessionId = '22222222-2222-4222-8222-222222222222';
  let stored, active = true, linked = true, calls = [];
  database.getMssqlPool = async () => ({ request() {
    const params = {};
    return { input(name, _type, value) { params[name] = value; return this; }, async query(query) {
      if (query.includes('INSERT INTO App.FleetOnConnectFlows')) stored = { ...params };
      else if (query.includes('OUTPUT inserted.Verifier')) {
        if (stored?.hash !== params.hash || stored?.state !== params.state) return { recordset: [] };
        stored.state = null; return { recordset: [{ Verifier: stored.verifier }] };
      } else if (query.includes('SET ConnectUserID')) Object.assign(stored, params);
      else if (query.includes('OUTPUT deleted')) {
        if (!stored || stored.hash !== params.hash || !stored.session) return { recordset: [] };
        const row = { ConnectUserID: stored.user, ProjectSessionID: stored.session, ParentExpiresAt: stored.expires };
        stored = null; return { recordset: [row] };
      } else if (query.includes('JOIN App.Users')) return { recordset: linked ? [{ UserID: 'USR001', UserOffMailId: null }] : [] };
      return { recordset: [] };
    } };
  } });
  global.fetch = async (url, options) => {
    calls.push({ url, options });
    assert.equal(options.headers['X-Project-Secret'], settings.CONNECT_PROJECT_SECRET);
    const body = JSON.parse(options.body);
    if (url.endsWith('/sso/exchange')) {
      assert.equal(body.codeVerifier, stored.verifier);
      return Response.json({ active: true, user: { id: userId }, projectSessionId, sessionExpiresAt: new Date(Date.now() + 600000).toISOString() });
    }
    return Response.json({ active, user: { id: userId } });
  };
  const flow = await connect.beginConnect();
  const location = new URL(flow.location), state = location.searchParams.get('state');
  assert.equal(location.searchParams.get('projectKey'), 'fleet-on');
  assert.equal(location.searchParams.get('codeChallenge'), createHash('sha256').update(stored.verifier).digest('base64url'));
  assert.ok(!flow.location.includes(settings.CONNECT_PROJECT_SECRET));
  await assert.rejects(connect.callbackConnect('wrong-browser', 'a'.repeat(43), state), { status: 401 });
  assert.equal(calls.length, 0);
  await connect.callbackConnect(flow.browserToken, 'a'.repeat(43), state);
  await assert.rejects(connect.callbackConnect(flow.browserToken, 'a'.repeat(43), state), { status: 401 });
  const identity = await connect.completeConnect(flow.browserToken);
  assert.equal(identity.userId, userId);
  await assert.rejects(connect.completeConnect(flow.browserToken), { status: 401 });
  await connect.assertConnect(identity, 'USR001');
  linked = false;
  await assert.rejects(connect.assertConnect(identity, 'USR001'), { status: 401 });
  linked = true; active = false;
  await assert.rejects(connect.assertConnect(identity), { status: 401 });
  const before = calls.length;
  await assert.rejects(connect.assertConnect({ ...identity, expiresAt: Date.now() - 1 }), { status: 401 });
  assert.equal(calls.length, before);
  global.fetch = async () => { throw Error('private network details'); };
  await assert.rejects(connect.assertConnect(identity), { status: 503, message: 'Connect is unavailable. Please try again.' });
});

test('Connect completion requires the configured browser origin and a flow cookie', async t => {
  const express = require('express');
  const router = require('../src/modules/auth/connect.routes').default;
  const settings = { CONNECT_API_URL: 'https://connect.example/api', CONNECT_FRONTEND_URL: 'https://fleet.example',
    CONNECT_CALLBACK_URL: 'https://fleet.example/api/v1/connect/callback', CONNECT_PROJECT_SECRET: 'x'.repeat(40) };
  const previous = Object.fromEntries(Object.keys(settings).map(key => [key, process.env[key]]));
  Object.assign(process.env, settings);
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  });
  const app = express(); app.use('/connect', router);
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const endpoint = `http://127.0.0.1:${server.address().port}/connect/complete`;
  for (const origin of [undefined, 'https://attacker.example']) {
    const response = await fetch(endpoint, { method: 'POST', headers: origin ? { Origin: origin } : {} });
    assert.equal(response.status, 403);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
  }
  const response = await fetch(endpoint, { method: 'POST', headers: { Origin: settings.CONNECT_FRONTEND_URL } });
  assert.equal(response.status, 401);
  assert.match((await response.json()).message, /browser session missing/);
});

test('Connect JWTs enforce remote validation and cannot mint an unbound OTP renewal', async t => {
  const jwt = require('jsonwebtoken');
  const { requireWebUser } = require('../src/middleware/bearer.middleware');
  const { createRefresh } = require('../src/modules/auth/auth.controller');
  const { AuthError } = require('../src/modules/auth/login-otp.service');
  const previousSecret = process.env.JWT_SECRET, originalAssert = connect.assertConnect;
  process.env.JWT_SECRET = 'test-secret-'.repeat(4);
  t.after(() => { connect.assertConnect = originalAssert; if (previousSecret === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = previousSecret; });
  const identity = { userId: '11111111-1111-4111-8111-111111111111', projectSessionId: '22222222-2222-4222-8222-222222222222', expiresAt: Date.now() + 60000 };
  const token = jwt.sign({ userId: 'USR001', connect: true, connectIdentity: identity }, process.env.JWT_SECRET,
    { algorithm: 'HS256', subject: 'USR001', issuer: 'fleeton', audience: 'fleeton-web', expiresIn: 60 });
  const req = { headers: { authorization: `Bearer ${token}` }, body: { email: 'user@example.com' } };
  const response = () => ({ locals: {}, setHeader() {}, status(value) { this.statusCode = value; return this; }, json(value) { this.body = value; return this; } });
  connect.assertConnect = async (received, localUserId) => { assert.deepEqual(received, identity); assert.equal(localUserId, 'USR001'); };
  const res = response(); let passed = false;
  await requireWebUser(req, res, () => { passed = true; });
  assert.equal(passed, true);
  assert.deepEqual(res.locals.connectIdentity, identity);
  await createRefresh(async () => assert.fail('Connect cannot renew as OTP'))(req, res, () => assert.fail('Unexpected error'));
  assert.equal(res.statusCode, 401);
  for (const status of [401, 503]) {
    connect.assertConnect = async () => { throw new AuthError(status, 'Session validation failed.'); };
    const rejected = response();
    await requireWebUser(req, rejected, () => assert.fail('Unverified Connect session passed'));
    assert.equal(rejected.statusCode, status);
  }
});
