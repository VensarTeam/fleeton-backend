const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { createLogin } = require('../src/modules/auth/auth.controller');
const { createLoginLimiter } = require('../src/modules/auth/auth.routes');
const { errorHandler } = require('../src/middleware/error.middleware');

const valid = { mobileNumber: '9876543210', password: ' password ' };

async function withApi(authenticate, run, limited = false) {
  const app = express();
  app.use(express.json());
  const { createOtpService } = require('../src/modules/auth/login-otp.service');
  const otp = createOtpService(async () => {});
  app.post('/api/v1/auth/login', ...(limited ? [createLoginLimiter()] : []), createLogin(authenticate, otp, () => {}));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const post = body => fetch(`http://127.0.0.1:${server.address().port}/api/v1/auth/login`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  });
  try { await run(post); } finally { await new Promise(resolve => server.close(resolve)); }
}

test('successful credentials preserve password and return only an OTP challenge', async () => {
  await withApi(async input => {
    assert.deepEqual(input, valid);
    return { IsSuccess: true, UserID: 'USR001', UserName: 'Driver', UserOffMailId: 'driver@example.com', Pwd: 'secret', PasswordHash: 'secret', FaceIdData: 'private' };
  }, async post => {
    const response = await post({ ...valid, mobileNumber: ` ${valid.mobileNumber} ` });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    const body = await response.json();
    assert.match(body.challengeId, /^[a-f0-9]{64}$/);
    assert.equal(body.requiresOtp, true);
    assert.equal(body.maskedEmail, 'd***@example.com');
    assert.ok(body.expiresIn > 0 && body.expiresIn <= 300);
    assert.deepEqual(Object.keys(body).sort(), ['success', 'message', 'requiresOtp', 'challengeId', 'maskedEmail', 'expiresIn', 'resendAfter'].sort());
  });
});

test('invalid bodies are rejected before querying SQL', async () => {
  await withApi(async () => { assert.fail('SQL must not be called'); }, async post => {
    for (const body of [null, [], {}, { ...valid, mobileNumber: 9876543210 },
      { ...valid, mobileNumber: "' OR 1=1--" }, { ...valid, password: ' ' },
      { ...valid, password: 'x'.repeat(73) }, { ...valid, password: '😀'.repeat(19) }]) {
      assert.equal((await post(body)).status, 400);
    }
  });
});

test('invalid credentials return 401', async () => {
  await withApi(async () => ({ IsSuccess: false, Message: 'Invalid mobile number or password.' }), async post => {
    const response = await post(valid);
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { success: false, message: 'Invalid mobile number or password.' });
  });
});

test('missing email blocks OTP delivery', async () => {
  await withApi(async () => ({ IsSuccess: true, UserID: 'USR001' }), async post => {
    const response = await post(valid);
    assert.equal(response.status, 400);
    assert.match((await response.json()).message, /Email is not configured/);
  });
});

test('email delivery failure returns 503 without exposing SMTP details or a challenge', async () => {
  const { createOtpService } = require('../src/modules/auth/login-otp.service');
  const app = express();
  app.use(express.json());
  const service = createOtpService(async () => { throw new Error('EAUTH private SMTP details'); });
  app.post('/login', createLogin(async () => ({ IsSuccess: true, UserID: 'USR001',
    UserOffMailId: 'user@example.com' }), service, () => {}));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(valid),
    });
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), { success: false, message: 'OTP delivery failed. Please try again later.' });
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('internal failures do not expose credentials or database messages', async () => {
  const original = console.error;
  const logs = [];
  console.error = (...args) => logs.push(args.join(' '));
  try {
    for (const authenticate of [
      async () => { throw new Error('sensitive-password'); },
      async () => ({ IsSuccess: false, Message: 'sensitive-password' }),
      async () => undefined,
      async () => ({ IsSuccess: true }),
    ]) {
      await withApi(authenticate, async post => {
        const response = await post(valid);
        assert.equal(response.status, 500);
        assert.deepEqual(await response.json(), { success: false, message: 'Internal server error.' });
      });
    }
    assert.ok(logs.every(line => !line.includes('sensitive-password')));
  } finally { console.error = original; }
});

test('eleventh attempt is limited before authentication', async () => {
  let calls = 0;
  await withApi(async () => { calls++; return { IsSuccess: false, Message: 'Invalid mobile number or password.' }; }, async post => {
    for (let i = 0; i < 10; i++) assert.equal((await post(valid)).status, 401);
    const response = await post(valid);
    assert.equal(response.status, 429);
    assert.ok(Number(response.headers.get('retry-after')) > 0);
    assert.equal(calls, 10);
  }, true);
});

test('inline login verifies Pwd, then bcrypt PasswordHash, and excludes hashes from results', async () => {
  const db = require('../src/core/database/mssql.connection');
  const { authenticate } = require('../src/modules/auth/auth.service');
  const { hash } = require('bcryptjs');
  const { createHash } = require('node:crypto');
  const original = db.getMssqlPool;
  const storedHash = await hash(valid.password, 4);
  let rows = [{ UserID: 'USR001', PasswordHash: storedHash }];
  db.getMssqlPool = async () => ({ request() {
    const bound = [];
    return {
      input(name, type, value) { bound.push([name, type.length, value]); return this; },
      async query(query) {
        assert.deepEqual(bound, [['MobileNumber', 12, valid.mobileNumber]]);
        assert.match(query, /U.UserMobile = @MobileNumber/);
        assert.match(query, /ISNULL\(U.UserActive, 0\) = 1/);
        assert.match(query, /U.Pwd, U.PasswordHash/);
        assert.match(query, /COALESCE\(E.FirstName, U.UserName\)/);
        assert.match(query, /ORDER BY UR.AppID, UR.RoleID/);
        assert.ok(!/@Password|\bUPDATE\b|DeviceId|UserDeviceSessions|\bEXEC\b/i.test(query));
        return { recordset: rows };
      },
      async execute() { assert.fail('Login must not execute a stored procedure'); },
    };
  } });
  try {
    const success = await authenticate(valid);
    assert.equal(success.UserID, 'USR001');
    assert.equal(success.IsSuccess, true);
    assert.equal(success.PasswordHash, undefined);
    const rejected = { IsSuccess: false, Message: 'Invalid mobile number or password.' };
    for (const password of ['wrong-password', valid.password.trim(), storedHash]) {
      assert.deepEqual(await authenticate({ ...valid, password }), rejected);
    }
    rows = [];
    assert.deepEqual(await authenticate(valid), rejected);
    const md5 = value => createHash('md5').update(value).digest('hex');
    const otherHash = await hash('other-password', 4);
    for (const row of [
      { Pwd: md5(valid.password), PasswordHash: null },
      { Pwd: md5(valid.password).toUpperCase(), PasswordHash: null },
      { Pwd: valid.password, PasswordHash: null },
      { Pwd: md5(valid.password), PasswordHash: otherHash },
      { Pwd: md5('other-password'), PasswordHash: storedHash },
    ]) {
      rows = [{ UserID: 'USR001', ...row }];
      const matched = await authenticate(valid);
      assert.equal(matched.IsSuccess, true);
      assert.equal(matched.Pwd, undefined);
      assert.equal(matched.PasswordHash, undefined);
      assert.deepEqual(await authenticate({ ...valid, password: 'wrong-password' }), rejected);
    }
    // Stored digests are not usable as passwords.
    for (const Pwd of [md5(valid.password), storedHash]) {
      rows = [{ UserID: 'USR001', Pwd, PasswordHash: null }];
      assert.deepEqual(await authenticate({ ...valid, password: Pwd }), rejected);
    }
    for (const Pwd of [null, '', '   ']) {
      rows = [{ UserID: 'USR001', Pwd, PasswordHash: null }];
      assert.deepEqual(await authenticate(valid), rejected);
    }
    rows = [{ UserID: 'USR001', PasswordHash: 'unsupported' }];
    assert.deepEqual(await authenticate(valid), rejected);
    rows = [{ UserID: 'USR001', PasswordHash: storedHash }, { UserID: 'USR002', PasswordHash: storedHash }];
    assert.deepEqual(await authenticate(valid), rejected);
  } finally { db.getMssqlPool = original; }
});

test('application mounts the login endpoint and publishes its OpenAPI contract', async () => {
  const app = require('../src/app').default;
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const response = await fetch(`${base}/api/v1/auth/login`, {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
    });
    assert.equal(response.status, 400);
    const spec = await (await fetch(`${base}/api-docs/openapi.json`)).json();
    assert.deepEqual(spec.paths['/api/v1/auth/login'].post.requestBody.content['application/json'].schema.required,
      ['mobileNumber', 'password']);
    assert.ok(spec.paths['/api/v1/auth/verify-login-otp']);
    assert.ok(spec.paths['/api/v1/auth/resend-login-otp']);
    for (const path of ['verify-login-otp', 'resend-login-otp']) {
      const otpResponse = await fetch(`${base}/api/v1/auth/${path}`, {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}',
      });
      assert.equal(otpResponse.status, 400);
    }
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('credentialed browser requests receive an allowed CORS origin', async () => {
  const app = require('../src/app').default;
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  try {
    const allowed = await fetch(`${base}/api/v1/auth/login`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'http://127.0.0.1:5173',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'content-type,authorization',
      },
    });
    assert.equal(allowed.status, 204);
    assert.equal(allowed.headers.get('access-control-allow-origin'), 'http://127.0.0.1:5173');
    assert.equal(allowed.headers.get('access-control-allow-credentials'), 'true');
    assert.match(allowed.headers.get('access-control-expose-headers') || '', /Retry-After/i);

    const swagger = await fetch(`${base}/api/v1/auth/login`, {
      method: 'OPTIONS',
      headers: {
        Origin: 'http://localhost:3001',
        'Access-Control-Request-Method': 'POST',
        'Access-Control-Request-Headers': 'content-type',
      },
    });
    assert.equal(swagger.status, 204);
    assert.equal(swagger.headers.get('access-control-allow-origin'), 'http://localhost:3001');
    assert.equal(swagger.headers.get('access-control-allow-credentials'), 'true');

    const denied = await fetch(`${base}/health`, {
      headers: { Origin: 'http://evil.example' },
    });
    assert.equal(denied.status, 200);
    assert.equal(denied.headers.get('access-control-allow-origin'), null);
  } finally { await new Promise(resolve => server.close(resolve)); }
});
