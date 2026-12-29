const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const sql = require('mssql');
const database = require('../src/core/database/mssql.connection');
const { linkFleetxVehicle } = require('../src/modules/assets/link-fleetx.repository');
const { createFleetxLinkRouter } = require('../src/modules/assets/link-fleetx.routes');
const { attachFleetxGps, fleetxDirectoryRows } = require('../src/modules/assets/asset-gps');
const { errorHandler } = require('../src/middleware/error.middleware');
const reference = { accnt: 'LCV', subcode: 48, mjCode: 2 };
const target = { Category: 'LCV', Vehicle_id: 48, MjCode: 2, Reg_no: 'AS01GH3639' };
const source = { vehicleId: '3311128', vehicleNumber: 'TR8237', licensePlate: null, status: 'installed', deviceId: 'GPS1' };

function mockDatabase(t, options = {}) {
  const calls = { insert: [], rollback: 0, commit: 0 };
  t.mock.method(database, 'getMssqlPool', async () => ({}));
  t.mock.method(sql, 'Transaction', function () {
    this.on = () => {};
    this.begin = async level => { calls.level = level; };
    this.commit = async () => { calls.commit++; if (options.commitError) throw Error('acknowledgement lost'); };
    this.rollback = async () => { calls.rollback++; };
  });
  t.mock.method(sql, 'Request', function () {
    const inputs = {};
    this.input = (name, _type, value) => { inputs[name] = value; return this; };
    this.query = async text => {
      if (text.includes('SELECT Accnt AS Category')) return { recordset: options.missing ? [] : [target] };
      if (text.includes('AS vehicleId')) return { recordset: options.installations || [source] };
      if (text.includes('SELECT CASE')) return { recordset: [{ invalid: options.invalid || null }] };
      if (text.includes('INSERT dbo.Machiney_FleetX_AssetMapping')) {
        calls.insert.push(inputs);
        if (options.insertError) throw Object.assign(Error('duplicate'), { number: 2627 });
        return { recordset: [] };
      }
      throw Error('Unexpected SQL');
    };
  });
  return calls;
}

test('link persists complete ERP identity and authenticated author in a serializable transaction', async t => {
  const calls = mockDatabase(t);
  const result = await linkFleetxVehicle(reference, source.vehicleId, 'SADMIN');
  assert.equal(calls.level, sql.ISOLATION_LEVEL.SERIALIZABLE);
  assert.deepEqual(calls.insert, [{ VehicleId: source.vehicleId, Accnt: 'LCV', Subcode: 48, MjCode: 2, CreatedBy: 'SADMIN' }]);
  assert.equal(calls.commit, 1);
  assert.equal(calls.rollback, 0);
  assert.equal(result.alreadyLinked, false);
});

test('retrying the same saved link is idempotent', async t => {
  const calls = mockDatabase(t, { installations: [{ ...source, assetAccnt: 'LCV', assetSubcode: 48, assetMjCode: 2 }] });
  assert.equal((await linkFleetxVehicle(reference, source.vehicleId, 'SADMIN')).alreadyLinked, true);
  assert.equal(calls.insert.length, 0);
  assert.equal(calls.commit, 1);
});

test('missing ERP target cannot create an orphan mapping', async t => {
  const calls = mockDatabase(t, { missing: true });
  await assert.rejects(linkFleetxVehicle(reference, source.vehicleId, 'SADMIN'), { status: 404 });
  assert.equal(calls.rollback, 1);
  assert.equal(calls.insert.length, 0);
});

test('a Fleetx vehicle already assigned elsewhere cannot be reassigned silently', async t => {
  const calls = mockDatabase(t, { invalid: 'linked' });
  await assert.rejects(linkFleetxVehicle(reference, source.vehicleId, 'SADMIN'), { status: 409 });
  assert.equal(calls.rollback, 1);
  assert.equal(calls.insert.length, 0);
});

test('ERP target with a different automatic GPS match cannot receive another link', async t => {
  const calls = mockDatabase(t, { installations: [source, { ...source, vehicleId: '99', vehicleNumber: target.Reg_no }] });
  await assert.rejects(linkFleetxVehicle(reference, source.vehicleId, 'SADMIN'), { status: 409 });
  assert.equal(calls.insert.length, 0);
});

test('a concurrent uniqueness conflict rolls back and returns a refreshable conflict', async t => {
  const calls = mockDatabase(t, { insertError: true });
  await assert.rejects(linkFleetxVehicle(reference, source.vehicleId, 'SADMIN'), { status: 409 });
  assert.equal(calls.rollback, 1);
});

test('lost commit acknowledgement reports uncertain outcome rather than claiming failure', async t => {
  const calls = mockDatabase(t, { commitError: true });
  await assert.rejects(linkFleetxVehicle(reference, source.vehicleId, 'SADMIN'), { status: 503 });
  assert.equal(calls.rollback, 0);
});

test('explicit link supplies GPS despite different registrations and removes duplicate Fleetx-only row', () => {
  const linked = [{ ...source, assetAccnt: 'LCV', assetSubcode: 48, assetMjCode: 2 }];
  assert.equal(attachFleetxGps([target], linked)[0].fleetxGps.vehicleId, source.vehicleId);
  assert.equal(fleetxDirectoryRows([target], linked).length, 0);
});

async function server(t, link, authenticate) {
  const app = express();
  app.use(express.json());
  app.use('/assets', createFleetxLinkRouter(link, authenticate));
  app.use(errorHandler);
  const http = app.listen(0, '127.0.0.1');
  await new Promise(resolve => http.once('listening', resolve));
  t.after(() => new Promise(resolve => { http.close(resolve); http.closeAllConnections(); }));
  return `http://127.0.0.1:${http.address().port}/assets/LCV/48/2/fleetx-link`;
}

test('link endpoint requires authentication', async t => {
  let called = false;
  const url = await server(t, async () => { called = true; });
  assert.equal((await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ vehicleId: source.vehicleId }) })).status, 401);
  assert.equal(called, false);
});

test('link endpoint rejects malformed or additional fields and uses authenticated user identity', async t => {
  const calls = [];
  const url = await server(t, async (...args) => { calls.push(args); return {}; }, (_req, res, next) => { res.locals.userId = 'USR001'; next(); });
  const send = body => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  for (const body of [{}, [], { vehicleId: 3311128 }, { vehicleId: '-1' }, { vehicleId: '9223372036854775808' }, { vehicleId: source.vehicleId, createdBy: 'OTHER' }]) {
    assert.equal((await send(body)).status, 400);
  }
  assert.equal(calls.length, 0);
  assert.equal((await send({ vehicleId: source.vehicleId })).status, 200);
  assert.deepEqual(calls, [[reference, source.vehicleId, 'USR001']]);
});
