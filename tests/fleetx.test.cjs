const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { createFleetxClient } = require('../src/modules/fleetx/fleetx.client');
const { createFleetxService } = require('../src/modules/fleetx/fleetx.service');
const { createFleetxRouter } = require('../src/modules/fleetx/fleetx.routes');
const { fleetxRepository } = require('../src/modules/fleetx/fleetx.repository');
const { errorHandler } = require('../src/middleware/error.middleware');
const { attachFleetxGps, unregisteredFleetxVehicles, fleetxDirectoryRows } = require('../src/modules/assets/asset-gps');

test('combined asset directory appends only unmatched Fleetx vehicles as display-only rows', () => {
  const vehicle = { vehicleId: '9007199254740993', vehicleNumber: 'TR1616', vehicleName: 'Truck', licensePlate: null, deviceId: 'gps-1', status: 'installed' };
  const rows = fleetxDirectoryRows([{ Reg_no: 'EX103' }], [vehicle, { ...vehicle, vehicleId: '2', vehicleNumber: 'EX-103' }]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].source, 'fleetx');
  assert.equal(rows[0].Vehicle_id, 'FLEETX/9007199254740993');
  assert.equal(rows[0].fleetxGps.status, 'installed');
  assert.equal(rows[0].MjCode, undefined);
  assert.equal(fleetxDirectoryRows([], [{ ...vehicle, assetAccnt: 'TR', assetSubcode: 1, assetMjCode: 2 }]).length, 0);
});

test('unregistered Fleetx list excludes registration matches and explicit ERP mappings', () => {
  const vehicle = { vehicleId: '1', vehicleNumber: 'TR1616', licensePlate: null, deviceId: 'gps-1', status: 'installed' };
  assert.equal(unregisteredFleetxVehicles([], [vehicle]).length, 1);
  assert.equal(unregisteredFleetxVehicles([{ Reg_no: ' tr-1616 ' }], [vehicle]).length, 0);
  assert.equal(unregisteredFleetxVehicles([], [{ ...vehicle, assetAccnt: 'TR', assetSubcode: 8, assetMjCode: 2 }]).length, 0);
  const linked = { ...vehicle, assetAccnt: 'TR', assetSubcode: 8, assetMjCode: 2 };
  const rows = attachFleetxGps([
    { Category: 'TR', Vehicle_id: 8, MjCode: 2, Reg_no: 'DIFFERENT123' },
    { Category: 'TR', Vehicle_id: 9, MjCode: 2, Reg_no: 'TR1616' },
  ], [linked]);
  assert.equal(rows[0].fleetxGps.status, 'installed');
  assert.equal(rows[1].fleetxGps.status, 'not_recorded');
});

test('unregistered vehicles endpoint requires authentication and preserves source IDs', async t => {
  const app = express();
  let calls = 0;
  const list = async () => { calls++; return [{ vehicleId: '9007199254740993', vehicleNumber: 'TR1616' }]; };
  app.use('/protected', createFleetxRouter(undefined, undefined, list));
  app.use('/test', createFleetxRouter(undefined, (_req, _res, next) => next(), list));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  await require('node:events').once(server, 'listening');
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;
  assert.equal((await fetch(base + '/protected/unregistered-vehicles')).status, 401);
  assert.equal(calls, 0);
  const response = await fetch(base + '/test/unregistered-vehicles');
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal((await response.json()).vehicles[0].vehicleId, '9007199254740993');
});

test('asset GPS installations match normalized registration or license plate without duplicate rows', () => {
  const installation = { vehicleId: '9007199254740993', vehicleNumber: 'MH-40 CM 5987', licensePlate: 'MH40CM5987', deviceId: 'tracker-1', status: 'installed' };
  const [asset] = attachFleetxGps([{ Reg_no: ' mh40cm5987 ' }], [installation]);
  assert.deepEqual(asset.fleetxGps, { vehicleId: installation.vehicleId, deviceId: 'tracker-1', status: 'installed' });
  assert.equal(attachFleetxGps([{ Reg_no: 'ALT123' }], [{ ...installation, licensePlate: 'ALT-123' }])[0].fleetxGps.status, 'installed');
});

test('missing, blank and unmapped registrations are unconfirmed rather than reported installed', () => {
  const rows = attachFleetxGps([{ Reg_no: null }, { Reg_no: '' }, { Reg_no: 'ERP001' }], [
    { vehicleId: '1', vehicleNumber: null, licensePlate: '', deviceId: 'tracker', status: 'installed' },
  ]);
  assert.equal(rows.length, 3);
  assert.ok(rows.every(row => row.fleetxGps.status === 'not_recorded' && row.fleetxGps.deviceId === null));
});

test('duplicate ERP or Fleetx registrations require mapping verification', () => {
  const installation = { vehicleId: '1', vehicleNumber: 'REG123', licensePlate: null, deviceId: 'tracker', status: 'installed' };
  assert.ok(attachFleetxGps([{ Reg_no: 'REG123' }, { Reg_no: 'reg-123' }], [installation])
    .every(row => row.fleetxGps.status === 'ambiguous' && row.fleetxGps.deviceId === null));
  assert.equal(attachFleetxGps([{ Reg_no: 'REG123' }], [installation, { ...installation, vehicleId: '2' }])[0].fleetxGps.status, 'ambiguous');
});

test('recorded removals and matched vehicles with no device preserve their status', () => {
  for (const status of ['removed', 'not_recorded']) {
    const [asset] = attachFleetxGps([{ Reg_no: 'REG123' }], [{ vehicleId: '1', vehicleNumber: 'REG123', licensePlate: null, deviceId: null, status }]);
    assert.equal(asset.fleetxGps.status, status);
  }
});
const { startFleetxLiveSync } = require('../src/modules/fleetx/fleetx.scheduler');

const saved = { apiLogId: '42', rowsReceived: 1, rowsSkipped: 0, historyRowsInserted: 1 };
const snapshot = { vehicles: [{ vehicleId: '9007199254740993', lastUpdatedAt: 1797654600000, otherAttributes: { fuel: 5 } }] };
const flush = () => new Promise(resolve => setImmediate(resolve));

test('scheduler syncs immediately and every minute, then stops', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let calls = 0;
  const scheduler = startFleetxLiveSync({ syncLive: async () => { calls++; return saved; } }, { info() {}, error() {} });
  t.after(() => scheduler.stop());
  await flush();
  assert.equal(calls, 1);
  t.mock.timers.tick(59999);
  await flush();
  assert.equal(calls, 1);
  t.mock.timers.tick(1);
  await flush();
  assert.equal(calls, 2);
  t.mock.timers.tick(60000);
  await flush();
  assert.equal(calls, 3);
  await scheduler.stop();
  t.mock.timers.tick(120000);
  await flush();
  assert.equal(calls, 3);
});

test('scheduler skips overlapping runs and waits for its save during shutdown', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let calls = 0, finish;
  const scheduler = startFleetxLiveSync({ syncLive: () => {
    calls++;
    return new Promise(resolve => { finish = () => resolve(saved); });
  } }, { info() {}, error() {} });
  await flush();
  t.mock.timers.tick(180000);
  await flush();
  assert.equal(calls, 1);
  let stopped = false;
  const shutdown = scheduler.stop().then(() => { stopped = true; });
  await flush();
  assert.equal(stopped, false);
  finish();
  await shutdown;
  assert.equal(stopped, true);
  t.mock.timers.tick(60000);
  await flush();
  assert.equal(calls, 1);
});

test('scheduler recovers on the next minute after failure without leaking error details', async t => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let calls = 0;
  const logs = [];
  const scheduler = startFleetxLiveSync({ syncLive: async () => {
    if (++calls === 1) throw Error('private token and SQL');
    return saved;
  } }, { info: (...args) => logs.push(args), error: (...args) => logs.push(args) });
  t.after(() => scheduler.stop());
  await flush();
  t.mock.timers.tick(60000);
  await flush();
  assert.equal(calls, 2);
  assert.equal(logs.length, 2);
  assert.ok(!JSON.stringify(logs).includes('private'));
});

function credentials(t, token = 'old') {
  const values = { FLEETX_ACCESS_TOKEN: token, FLEETX_USERNAME: 'user', FLEETX_PASSWORD: 'secret' };
  const old = Object.fromEntries(Object.keys(values).map(key => [key, process.env[key]]));
  Object.assign(process.env, values);
  t.after(() => { for (const [key, value] of Object.entries(old)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  } });
}

test('Fleetx client renews once after 401 and keeps credentials off live requests', async t => {
  credentials(t);
  const calls = [];
  const client = createFleetxClient(async (url, options) => {
    calls.push({ url, options });
    if (url.endsWith('/login')) {
      assert.equal(options.body.get('password'), 'secret');
      return Response.json({ access_token: 'new' });
    }
    return options.headers.Authorization === 'Bearer old'
      ? new Response('', { status: 401 }) : Response.json(snapshot);
  });
  assert.deepEqual(await client.live(), snapshot);
  assert.equal(calls.length, 3);
  assert.ok(calls.every(call => call.options.redirect === 'error'));
  assert.equal(calls[2].options.headers.Authorization, 'Bearer new');
  assert.equal(calls[2].options.body, undefined);
});

test('initial login is shared by simultaneous requests', async t => {
  credentials(t, '');
  let logins = 0;
  const client = createFleetxClient(async url => {
    if (url.endsWith('/login')) { logins++; return Response.json({ access_token: 'new' }); }
    return Response.json(snapshot);
  });
  await Promise.all([client.live(), client.live()]);
  assert.equal(logins, 1);
});

test('Fleetx failures are bounded and do not expose upstream messages', async t => {
  credentials(t);
  let attempts = 0;
  const client = createFleetxClient(async url => {
    attempts++;
    return url.endsWith('/login') ? Response.json({ access_token: 'new' }) : new Response('secret', { status: 401 });
  });
  await assert.rejects(client.live(), error => error.status === 502 && !error.message.includes('secret'));
  assert.equal(attempts, 3);
  await assert.rejects(createFleetxClient(async () => { throw new DOMException('secret', 'TimeoutError'); }).live(), { status: 504 });
  await assert.rejects(createFleetxClient(async () => new Response('secret')).live(), { status: 502 });
});

test('missing Fleetx configuration fails safely without making a request', async t => {
  credentials(t, '');
  delete process.env.FLEETX_USERNAME;
  await assert.rejects(createFleetxClient(async () => assert.fail('No request expected')).live(), { status: 503 });
});

test('live sync passes only vehicles to SQL, including empty snapshots and imperfect readings', async () => {
  for (const vehicles of [snapshot.vehicles, [], [{ vehicleId: 0 }]]) {
    const service = createFleetxService({ live: async () => ({ vehicles }) }, {
      saveLive: async rows => { assert.deepEqual(rows, vehicles); return saved; },
      logFailure: async () => assert.fail('No failure expected'),
    });
    assert.deepEqual(await service.syncLive(), saved);
  }
});

test('invalid upstream snapshots are logged and never reach the save procedure', async () => {
  for (const value of [null, {}, [], { vehicles: {} }, { vehicles: [null] }]) {
    const logs = [];
    const service = createFleetxService({ live: async () => value }, {
      saveLive: async () => assert.fail('Invalid snapshot must not be saved'),
      logFailure: async message => logs.push(message),
    });
    await assert.rejects(service.syncLive(), { status: 502 });
    assert.equal(logs.length, 1);
  }
});

test('database failures are sanitized and release the sync lock', async () => {
  let calls = 0;
  const service = createFleetxService({ live: async () => snapshot }, {
    saveLive: async () => { if (++calls === 1) throw Error('private SQL and payload'); return saved; },
    logFailure: async () => assert.fail('Procedure owns SQL failure logging'),
  });
  await assert.rejects(service.syncLive(), error => error.status === 503 && !error.message.includes('private'));
  assert.deepEqual(await service.syncLive(), saved);
});

test('overlapping sync is rejected while first completes normally', async () => {
  let finish;
  const service = createFleetxService({ live: () => new Promise(resolve => { finish = resolve; }) }, {
    saveLive: async () => saved, logFailure: async () => {},
  });
  const first = service.syncLive();
  await assert.rejects(service.syncLive(), { status: 409 });
  finish(snapshot);
  assert.deepEqual(await first, saved);
});

test('repository binds full JSON as NVARCHAR(MAX) and executes the supplied procedure', async t => {
  const db = require('../src/core/database/mssql.connection');
  const sql = require('mssql');
  const inputs = [];
  t.mock.method(db, 'getMssqlPool', async () => ({ request: () => ({
    input(name, type, value) { inputs.push({ name, type, value }); return this; },
    async execute(name) { assert.equal(name, 'dbo.Machinery_FleetX_SaveLive'); return { recordset: [saved] }; },
  }) }));
  assert.deepEqual(await fleetxRepository.saveLive(snapshot.vehicles), saved);
  assert.equal(inputs[0].name, 'Json');
  assert.equal(inputs[0].type.length, sql.MAX);
  assert.deepEqual(JSON.parse(inputs[0].value), snapshot.vehicles);
});

test('HTTP sync requires a web token and returns persisted counts', async () => {
  const app = express();
  app.use('/protected', createFleetxRouter({ syncLive: async () => assert.fail('Must authenticate first') }));
  app.use('/test', createFleetxRouter({ syncLive: async () => saved }, (_req, _res, next) => next()));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  await require('node:events').once(server, 'listening');
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    assert.equal((await fetch(base + '/protected/sync/live', { method: 'POST' })).status, 401);
    const response = await fetch(base + '/test/sync/live', { method: 'POST' });
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.deepEqual(await response.json(), { success: true, ...saved });
    assert.equal((await fetch(base + '/test/sync/live')).status, 404);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('application mounts authenticated live sync and publishes its contract', async () => {
  const app = require('../src/app').default;
  const server = app.listen(0, '127.0.0.1');
  await require('node:events').once(server, 'listening');
  try {
    const base = `http://127.0.0.1:${server.address().port}`;
    assert.equal((await fetch(base + '/api/v1/fleetx/sync/live', { method: 'POST' })).status, 401);
    const spec = await (await fetch(base + '/api-docs/openapi.json')).json();
    assert.ok(spec.paths['/api/v1/fleetx/sync/live'].post.security);
  } finally { await new Promise(resolve => server.close(resolve)); }
});
