const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const sql = require('mssql');
const database = require('../src/core/database/mssql.connection');
const router = require('../src/modules/auth/connect-accounts.routes').default;

test('FleetTrack account provisioning authenticates, searches safely and serializes explicit links', async t => {
  const settings = { CONNECT_PROVISIONING_SECRET: 'p'.repeat(43), CONNECT_PROVISIONING_ACTOR_ID: 'ADM001' };
  const previous = Object.fromEntries(Object.keys(settings).map(key => [key, process.env[key]]));
  Object.assign(process.env, settings);
  t.after(() => { for (const [key, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  } });
  let actorActive = true, targetActive = true, conflict = false, linked = false, commits = 0, rollbacks = 0;
  const calls = [];
  const account = { id: 'USR001', name: 'Existing user', email: 'user@example.com', mobile: '9000000000', role: 'Manager', active: true };
  const request = () => {
    const params = {};
    return { input(name, _type, value) { params[name] = value; return this; }, async query(query) {
      calls.push({ query, params });
      if (query.includes('WHERE UserID=@actor')) return { recordset: actorActive ? [{ UserID: 'ADM001' }] : [] };
      if (query.includes('sp_getapplock')) return { recordset: [{ result: 0 }] };
      if (query.includes('WITH (UPDLOCK,HOLDLOCK)')) return { recordset: targetActive ? [{ UserID: 'USR001' }] : [] };
      if (query.includes('UserID<>@local')) return { recordset: conflict ? [{ UserID: 'OTHER' }] : [] };
      if (query.includes('INSERT INTO')) { linked = true; return { recordset: [] }; }
      if (query.includes('CHARINDEX')) return { recordset: [account] };
      return { recordset: linked ? [account] : [] };
    } };
  };
  t.mock.method(database, 'getMssqlPool', async () => ({ request }));
  t.mock.method(sql.Transaction.prototype, 'begin', async () => {});
  t.mock.method(sql.Transaction.prototype, 'request', request);
  t.mock.method(sql.Transaction.prototype, 'commit', async () => { commits++; });
  t.mock.method(sql.Transaction.prototype, 'rollback', async () => { rollbacks++; });
  const app = express(); app.use(express.json()); app.use('/accounts', router);
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => { server.closeAllConnections(); server.close(resolve); }));
  const userId = '11111111-1111-4111-8111-111111111111';
  const call = async (action, body = {}, secret = settings.CONNECT_PROVISIONING_SECRET, project = 'fleet-on') => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/accounts/${action}`, { method: 'POST', signal: AbortSignal.timeout(3000),
      headers: { 'content-type': 'application/json', 'x-connect-provisioning-secret': secret, 'x-connect-project-key': project },
      body: JSON.stringify({ connectUserId: userId, ...body }) });
    assert.equal(response.headers.get('cache-control'), 'no-store');
    return { status: response.status, body: await response.json() };
  };
  assert.equal((await call('query', {}, 'wrong')).status, 401);
  assert.equal((await call('query', {}, undefined, 'other')).status, 401);
  assert.equal(calls.length, 0);
  actorActive = false;
  assert.equal((await call('query')).status, 403); actorActive = true;
  assert.equal((await call('query', { connectUserId: 'bad' })).status, 400);
  const result = await call('query', { query: "x%' OR 1=1--" });
  assert.equal(result.status, 200); assert.equal(result.body.canCreate, false);
  assert.deepEqual(result.body.candidates, [account]);
  const search = calls.find(c => c.query.includes('CHARINDEX'));
  assert.equal(search.params.query, "x%' or 1=1--"); assert(!search.query.includes("1=1--"));
  assert.equal((await call('create')).status, 400);
  assert.equal((await call('link', { localUserId: 'TOOLONG' })).status, 400);
  targetActive = false;
  assert.equal((await call('link', { localUserId: 'USR001' })).status, 404); targetActive = true;
  conflict = true;
  assert.equal((await call('link', { localUserId: 'USR001' })).status, 409); conflict = false;
  assert.equal(commits, 0); assert.equal(rollbacks, 2);
  for (let retry = 0; retry < 2; retry++) {
    const saved = await call('link', { localUserId: 'USR001' });
    assert.equal(saved.status, 200); assert.equal(saved.body.account.id, 'USR001');
  }
  assert.equal(commits, 2);
  assert(calls.some(c => c.query.includes('sp_getapplock')));
  assert(!calls.some(c => /PasswordHash|\bPwd\b|UPDATE App.Users/.test(c.query)));
});
