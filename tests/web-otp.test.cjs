const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const jwt = require('jsonwebtoken');
const { createOtpService } = require('../src/modules/auth/login-otp.service');
const { createLogin, createVerifyLoginOtp, createResendLoginOtp } = require('../src/modules/auth/auth.controller');
const { errorHandler } = require('../src/middleware/error.middleware');
const identity = { userId: 'USR001', email: 'user@example.com', name: 'User' };
const invalid = '000000'; // Generated codes start at 100000.

test('missing SMTP password and invalid JWT configuration return safe 503 responses before sending email', async () => {
  const settings = {
    JWT_SECRET: 'test-secret-'.repeat(4), SMTP_HOST: 'smtp.example.com', SMTP_PORT: '587',
    SMTP_USER: 'test-user', SMTP_PASS: 'private-test-password', SMTP_FROM_EMAIL: 'test@example.com',
  };
  const previous = Object.fromEntries(Object.keys(settings).map(key => [key, process.env[key]]));
  const originalLog = console.error;
  const logs = [];
  console.error = (...args) => logs.push(JSON.stringify(args));
  try {
    for (const scenario of [
      { setting: 'SMTP_PASS', value: undefined, service: 'OTP email service' },
      { setting: 'JWT_SECRET', value: 'short', service: 'Login service' },
    ]) {
      Object.assign(process.env, settings);
      if (scenario.value === undefined) delete process.env[scenario.setting];
      else process.env[scenario.setting] = scenario.value;
      const handler = createLogin(async () => ({ IsSuccess: true, UserID: identity.userId,
        UserOffMailId: identity.email }), { request: async () => assert.fail('Email must not be sent') });
      const response = {
        set() { return this; },
        status(value) { this.statusCode = value; return this; },
        json(value) { this.body = value; return this; },
      };
      await handler({ body: { mobileNumber: '9876543210', password: 'private-login-password' } },
        response, () => assert.fail('Configuration failures must be handled'));
      assert.equal(response.statusCode, 503);
      assert.deepEqual(response.body, { success: false,
        message: `${scenario.service} is not configured. Please contact your administrator.` });
      assert.ok(logs.at(-1).includes(scenario.setting));
    }
    assert.ok(logs.every(line => !line.includes('private-') && !line.includes(settings.JWT_SECRET)));
  } finally {
    console.error = originalLog;
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
});

test('OTP is bound to challenge, expires, and cannot be replayed', async () => {
  let time = 1000, code;
  const service = createOtpService(async (_, otp) => { code = otp; }, () => time);
  let challenge = await service.request(identity);
  assert.throws(() => service.consume('a'.repeat(64), code));
  assert.equal(service.consume(challenge.challengeId, code).userId, identity.userId);
  assert.throws(() => service.consume(challenge.challengeId, code));
  challenge = await service.request(identity);
  time += 300000;
  assert.throws(() => service.consume(challenge.challengeId, code));
});

test('resend cooldown applies per account and failed attempts survive resends', async () => {
  let time = 1000, code, sends = 0;
  const service = createOtpService(async (_, otp) => { code = otp; sends++; }, () => time);
  const challenge = await service.request(identity);
  await assert.rejects(service.resend(challenge.challengeId), { status: 429 });
  await assert.rejects(service.request(identity), { status: 429 });
  for (let i = 0; i < 4; i++) assert.throws(() => service.consume(challenge.challengeId, invalid));
  time += 60000;
  const resent = await service.resend(challenge.challengeId);
  assert.equal(resent.expiresIn, 240);
  assert.equal(sends, 2);
  assert.throws(() => service.consume(challenge.challengeId, invalid));
  assert.throws(() => service.consume(challenge.challengeId, code));
});

test('new credential login invalidates previous challenge and failed delivery cannot be verified', async () => {
  let time = 1000, code, fail = false;
  const service = createOtpService(async (_, otp) => { code = otp; if (fail) throw Error('SMTP secret'); }, () => time);
  const first = await service.request(identity);
  time += 60000;
  const second = await service.request(identity);
  assert.throws(() => service.consume(first.challengeId, code));
  fail = true;
  time += 60000;
  await assert.rejects(service.resend(second.challengeId), /OTP delivery failed/);
  assert.throws(() => service.consume(second.challengeId, code));
});

test('HTTP credentials, resend and verification flow never completes login before valid OTP', async () => {
  let code, completions = 0, time = 1000;
  const service = createOtpService(async (_, otp) => { code = otp; }, () => time);
  const app = express();
  app.use(express.json());
  app.post('/login', createLogin(async () => ({ IsSuccess: true, UserID: identity.userId,
    UserOffMailId: identity.email }), service, () => {}));
  app.post('/verify', createVerifyLoginOtp(service, async (id, email) => {
    completions++;
    assert.deepEqual([id, email], [identity.userId, identity.email]);
    return { IsSuccess: true, UserID: id, token: 'signed-token', expiresIn: 3600, PasswordHash: 'private' };
  }));
  app.post('/resend', createResendLoginOtp(service));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const post = (path, body) => fetch(`http://127.0.0.1:${server.address().port}/${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  try {
    const response = await post('login', { mobileNumber: '9876543210', password: 'password' });
    const challenge = await response.json();
    assert.equal(response.status, 200);
    assert.equal(completions, 0);
    assert.equal(challenge.token, undefined);
    const body = { challengeId: challenge.challengeId };
    assert.equal((await post('verify', { ...body, otp: 123456 })).status, 400);
    assert.equal((await post('verify', { ...body, otp: invalid })).status, 401);
    const limited = await post('resend', body);
    assert.equal(limited.status, 429);
    assert.equal(limited.headers.get('retry-after'), '60');
    time += 60000;
    assert.equal((await post('resend', body)).status, 200);
    const success = await post('verify', { ...body, otp: code });
    const login = await success.json();
    assert.equal(success.status, 200);
    assert.equal(success.headers.get('cache-control'), 'no-store');
    assert.equal(login.token, 'signed-token');
    assert.equal(login.user.PasswordHash, undefined);
    assert.equal((await post('verify', { ...body, otp: code })).status, 401);
    assert.equal(completions, 1);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('sessions remain valid past one hour and expire exactly at midnight IST', async t => {
  const db = require('../src/core/database/mssql.connection');
  const { completeWebLogin } = require('../src/modules/auth/auth.service');
  const original = db.getMssqlPool, originalSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'test-secret-'.repeat(4);
  db.getMssqlPool = async () => ({ request() { return {
    input() { return this; },
    async query() { return { recordset: [{ UserID: identity.userId, UserOffMailId: identity.email }] }; },
  }; } });
  let now;
  t.mock.method(Date, 'now', () => now);
  try {
    for (const [loginAt, midnight] of [
      ['2026-12-28T06:30:00Z', '2026-12-28T18:30:00Z'],
      ['2026-12-28T18:29:59Z', '2026-12-28T18:30:00Z'],
      ['2026-12-28T18:30:00Z', '2026-12-29T18:30:00Z'],
      ['2026-12-31T18:29:59Z', '2026-12-31T18:30:00Z'],
    ]) {
      now = Date.parse(loginAt);
      const result = await completeWebLogin(identity.userId, identity.email);
      const end = Date.parse(midnight) / 1000;
      assert.equal(result.expiresAt, end * 1000);
      assert.equal(result.sessionEndsAt, result.expiresAt);
      assert.equal(result.expiresIn, end - now / 1000);
      const options = { algorithms: ['HS256'], issuer: 'fleeton', audience: 'fleeton-web' };
      assert.equal(jwt.verify(result.token, process.env.JWT_SECRET,
        { ...options, clockTimestamp: end - 1 }).exp, end);
      if (result.expiresIn > 3601) {
        assert.doesNotThrow(() => jwt.verify(result.token, process.env.JWT_SECRET,
          { ...options, clockTimestamp: now / 1000 + 3601 }));
      }
      assert.throws(() => jwt.verify(result.token, process.env.JWT_SECRET,
        { ...options, clockTimestamp: end }), { name: 'TokenExpiredError' });
      now = end * 1000;
      assert.equal((await completeWebLogin(identity.userId, identity.email, undefined, end)).IsSuccess, false);
    }
  } finally {
    db.getMssqlPool = original;
    if (originalSecret === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = originalSecret;
  }
});

test('final login checks active profile and email and issues a token without device calls', async () => {
  const db = require('../src/core/database/mssql.connection');
  const { completeWebLogin } = require('../src/modules/auth/auth.service');
  const original = db.getMssqlPool, originalSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'test-secret-'.repeat(4);
  let users = [{ UserID: identity.userId, UserOffMailId: identity.email, RoleId: 1 }];
  db.getMssqlPool = async () => ({ request() { return {
    input(name) { assert.equal(name, 'UserID'); return this; },
    async query(query) {
      assert.match(query, /U.UserActive = 1/);
      assert.ok(!/UserDeviceSessions|DeviceId/i.test(query));
      return { recordset: users };
    },
    async execute() { assert.fail('Device registration must not be called'); },
  }; } });
  try {
    const result = await completeWebLogin(identity.userId, identity.email);
    assert.equal(result.IsSuccess, true);
    const payload = jwt.verify(result.token, process.env.JWT_SECRET, {
      algorithms: ['HS256'], issuer: 'fleeton', audience: 'fleeton-web',
    });
    assert.equal(payload.sub, identity.userId);
    assert.equal(payload.exp, payload.sessionEnd);
    assert.equal(result.expiresAt, payload.exp * 1000);
    assert.equal(new Date(result.sessionEndsAt).toISOString().slice(11), '18:30:00.000Z');
    assert.equal((await completeWebLogin(identity.userId, identity.email, undefined, payload.iat)).IsSuccess, false);
    assert.equal(payload.deviceId, undefined);

    const { requireWebUser } = require('../src/middleware/bearer.middleware');
    const { createRefresh } = require('../src/modules/auth/auth.controller');
    const app = express();
    app.use(express.json());
    app.post('/verify', createVerifyLoginOtp({ consume: () => identity }));
    app.post('/refresh', requireWebUser, createRefresh());
    const server = app.listen(0, '127.0.0.1');
    await require('node:events').once(server, 'listening');
    try {
      const post = (path, body, headers = {}) => fetch('http://127.0.0.1:' + server.address().port + path, {
        method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(body),
      });
      const verified = await post('/verify', { challengeId: 'a'.repeat(64), otp: '123456' });
      const cookie = verified.headers.get('set-cookie');
      assert.match(cookie, /HttpOnly/);
      const session = await verified.json();
      const headers = { Authorization: 'Bearer ' + session.token };
      assert.equal((await post('/refresh', identity, headers)).status, 401);
      headers.Cookie = cookie.split(';')[0];
      const refreshed = await post('/refresh', identity, headers);
      assert.equal(refreshed.status, 200);
      assert.equal((await refreshed.json()).sessionEndsAt, session.sessionEndsAt);
      users = [];
      assert.equal((await post('/refresh', identity, headers)).status, 401);
    } finally {
      server.close();
    }
    users = [];
    assert.equal((await completeWebLogin(identity.userId, identity.email)).IsSuccess, false);
    users = [{ UserID: identity.userId, UserOffMailId: 'changed@example.com' }];
    assert.equal((await completeWebLogin(identity.userId, identity.email)).IsSuccess, false);
  } finally {
    db.getMssqlPool = original;
    if (originalSecret === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = originalSecret;
  }
});
