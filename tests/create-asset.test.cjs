const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { newAsset, newAssetDocuments, syncDocumentExpiries, assetFields } = require('../src/modules/assets/create-asset.validation');
const { createNewAssetService } = require('../src/modules/assets/create-asset.service');
const { createNewAssetRouter } = require('../src/modules/assets/create-asset.routes');
const { AssetCommitUncertainError, newAssetRepository } = require('../src/modules/assets/create-asset.repository');
const { errorHandler } = require('../src/middleware/error.middleware');
const { HttpError } = require('../src/core/http-error');
const input = { accnt: 'LMV', subcode: 9999, mjCode: 1, locationId: 1, assetDesc: 'New asset', machMakeId: 1, machModelId: 1, machCapacityId: 1 };
const metadata = { documentType: 'ASSET_IMAGE', documentName: 'Photo' };
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Wl6yV8AAAAASUVORK5CYII=', 'base64');
const file = () => ({ originalname: 'photo.png', buffer: png, size: png.length });
function deps() {
  const calls = { put: [], remove: [], create: [] };
  const repository = { validate: async () => {}, create: async (...args) => { calls.create.push(args); return { asset: args[0], documents: args[1].map((doc, i) => ({ documentId: String(i + 1), ...doc.metadata, filePath: doc.filePath })) }; } };
  const storage = { prefix: ref => `fleeton/assets/${ref.accnt}/${ref.subcode}/${ref.mjCode}/`, put: async (key, data) => { calls.put.push({ key, data }); return { key, versionId: 'v1' }; }, remove: async value => { calls.remove.push(value); } };
  return { calls, repository, storage, service: createNewAssetService(repository, () => storage) };
}
test('new asset validates SQL lengths, required ERP fields, dates and protected fields', () => {
  assert.equal(newAsset(input).quantity, 1);
  assert.equal(newAsset(input).feMakeId, 0);
  for (const change of [{ subcode: 0 }, { subcode: '1' }, { locationId: null }, { mjCode: 2147483648 }, { assetDesc: 'x'.repeat(101) }, { regNo: 'x'.repeat(21) }, { invDate: '2026-02-30' }, { invDate: '1700-01-01' }, { invValue: NaN }, { quantity: -1 }, { createdBy: 'OTHER' }, { filePath: 'public' }, { machModelId: 0 }, { feMakeId: 1 }, { workingStatus: 'X' }, { assetStatus: 'X' }]) assert.throws(() => newAsset({ ...input, ...change }), JSON.stringify(change));
  assert.equal(newAsset({ ...input, invDate: '2026-12-23' }).invDate, '2026-12-23');
});
test('document count and metadata must match files; latest expiry is kept consistent with dashboard fields', () => {
  assert.throws(() => newAssetDocuments([metadata], 0));
  assert.throws(() => newAssetDocuments(Array(10).fill(metadata), 10));
  assert.throws(() => newAssetDocuments([{ ...metadata, createdBy: 'other' }], 1));
  const docs = newAssetDocuments([{ documentType: 'INSURANCE', documentName: 'Old', expiryDate: '2026-01-01' }, { documentType: 'INSURANCE', documentName: 'New', expiryDate: '2027-01-01' }], 2);
  const asset = newAsset(input);
  syncDocumentExpiries(asset, docs);
  assert.equal(asset.insuredUpto, '2027-01-01');
  assert.throws(() => syncDocumentExpiries(newAsset({ ...input, insuredUpto: '2028-01-01' }), docs));
});

test('Fleetx import keeps BIGINT source IDs as strings and rejects malformed IDs', () => {
  assert.equal(newAsset({ ...input, fleetxVehicleId: '9007199254740993' }).fleetxVehicleId, '9007199254740993');
  for (const fleetxVehicleId of [123, '', '0', '-1', '1 OR 1=1', '9223372036854775808']) {
    assert.throws(() => newAsset({ ...input, fleetxVehicleId }));
  }
});
test('all files validate before uploads; duplicate asset fails before storage', async () => {
  const d = deps();
  await assert.rejects(d.service.create(input, [metadata, metadata], [file(), { ...file(), originalname: 'fake.pdf' }], 'USR001'), e => e.status === 415);
  assert.equal(d.calls.put.length, 0);
  d.repository.validate = async () => { throw new HttpError(409, 'Duplicate'); };
  await assert.rejects(d.service.create(input, [metadata], [file()], 'USR001'), e => e.status === 409);
  assert.equal(d.calls.put.length, 0);
});
test('asset and all document paths are passed to one repository transaction with authenticated creator', async () => {
  const d = deps();
  const result = await d.service.create(input, [metadata, { ...metadata, documentName: 'Second image' }], [file(), file()], 'USR001');
  assert.equal(result.documents.length, 2);
  assert.equal(d.calls.create.length, 1);
  assert.equal(d.calls.create[0][2], 'USR001');
  assert.equal(new Set(d.calls.put.map(item => item.key)).size, 2);
  for (const doc of result.documents) assert.match(doc.filePath, /^fleeton\/assets\/LMV\/9999\/1\/[a-f0-9-]+\.png$/);
  assert.equal(d.calls.remove.length, 0);
});
test('partial storage failure removes completed versions and never creates SQL rows', async () => {
  const d = deps();
  const put = d.storage.put;
  d.storage.put = async (...args) => { if (d.calls.put.length) throw new HttpError(503, 'Storage failed'); return put(...args); };
  await assert.rejects(d.service.create(input, [metadata, metadata], [file(), file()], 'USR001'), e => e.status === 503);
  assert.equal(d.calls.create.length, 0);
  assert.deepEqual(d.calls.remove, [{ key: d.calls.put[0].key, versionId: 'v1' }]);
});
test('SQL failure removes all uploaded objects; an uncertain commit preserves files for reconciliation', async () => {
  const d = deps();
  d.repository.create = async () => { throw new HttpError(409, 'Duplicate'); };
  await assert.rejects(d.service.create(input, [metadata, metadata], [file(), file()], 'USR001'), e => e.status === 409);
  assert.equal(d.calls.remove.length, 2);
  const uncertain = deps();
  uncertain.repository.create = async () => { throw new AssetCommitUncertainError('Uncertain'); };
  await assert.rejects(uncertain.service.create(input, [metadata], [file()], 'USR001'), e => e.status === 503);
  assert.equal(uncertain.calls.remove.length, 0);
});
test('asset-only creation does not require B3', async () => {
  const d = deps();
  const service = createNewAssetService(d.repository, () => { throw new Error('Must not use storage'); });
  assert.equal((await service.create(input, [], [], 'USR001')).documents.length, 0);
});
test('SQL repository commits both tables together and rolls back a failed document insert', async t => {
  const sql = require('mssql');
  const connection = require('../src/core/database/mssql.connection');
  const original = { Transaction: sql.Transaction, Request: sql.Request, pool: connection.getMssqlPool };
  t.after(() => { sql.Transaction = original.Transaction; sql.Request = original.Request; connection.getMssqlPool = original.pool; });
  const calls = [];
  let fail = false;
  let failMapping = false;
  const fakePool = {};
  connection.getMssqlPool = async () => fakePool;
  sql.Transaction = class {
    constructor(pool) { assert.equal(pool, fakePool); }
    on() {}
    async begin(level) { assert.equal(level, sql.ISOLATION_LEVEL.SERIALIZABLE); calls.push('begin'); }
    async commit() { calls.push('commit'); }
    async rollback() { calls.push('rollback'); }
  };
  sql.Request = class {
    constructor(transaction) { assert.ok(transaction instanceof sql.Transaction); this.params = {}; }
    input(name, type, value) { this.params[name] = value; return this; }
    async query(text) {
      if (text.includes('SELECT CASE')) return { recordset: [{ invalid: null }] };
      if (text.includes('INSERT INTO Assets.Mast_AssetDetails')) { calls.push('asset'); assert.equal(this.params.CreatedBy, 'USR001'); return {}; }
      if (text.includes('INSERT dbo.Machiney_FleetX_AssetMapping')) {
        calls.push('mapping'); assert.equal(this.params.VehicleId, '3310507');
        if (failMapping) throw new HttpError(409, 'Already mapped');
        return {};
      }
      assert.ok(text.includes('INSERT INTO Assets.AssetDocuments'));
      calls.push('document');
      assert.equal(this.params.Accnt, 'LMV');
      assert.equal(this.params.Subcode, 9999);
      assert.equal(this.params.MjCode, 1);
      if (fail) throw new HttpError(500, 'SQL failed');
      return { recordset: [{ documentId: '123' }] };
    }
  };
  const doc = { metadata: newAssetDocuments([metadata], 1)[0], file: { buffer: png, fileName: 'photo.png', extension: '.png', mime: 'image/png', size: png.length }, filePath: 'fleeton/assets/LMV/9999/1/test.png' };
  await newAssetRepository.create(newAsset(input), [doc], 'USR001');
  assert.deepEqual(calls, ['begin', 'asset', 'document', 'commit']);
  calls.length = 0; fail = true;
  await assert.rejects(newAssetRepository.create(newAsset(input), [doc], 'USR001'));
  assert.deepEqual(calls, ['begin', 'asset', 'document', 'rollback']);
  calls.length = 0; fail = false;
  await newAssetRepository.create(newAsset({ ...input, fleetxVehicleId: '3310507' }), [], 'USR001');
  assert.deepEqual(calls, ['begin', 'asset', 'mapping', 'commit']);
  calls.length = 0; failMapping = true;
  await assert.rejects(newAssetRepository.create(newAsset({ ...input, fleetxVehicleId: '3310507' }), [], 'USR001'), { status: 409 });
  assert.deepEqual(calls, ['begin', 'asset', 'mapping', 'rollback']);
});
test('HTTP endpoint requires authentication and accepts matching multipart metadata/files', async t => {
  const app = express();
  app.use('/assets', createNewAssetRouter(deps().service));
  app.use('/test', createNewAssetRouter(deps().service, (_req, res, next) => { res.locals.userId = 'USR001'; next(); }));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const url = `http://127.0.0.1:${server.address().port}`;
  assert.equal((await fetch(url + '/assets', { method: 'POST' })).status, 401);
  const form = new FormData();
  form.append('asset', JSON.stringify(input));
  form.append('documents', JSON.stringify([metadata]));
  form.append('files', new Blob([png]), 'photo.png');
  const result = await fetch(url + '/test', { method: 'POST', body: form });
  assert.equal(result.status, 201);
  assert.equal((await result.json()).documents.length, 1);
  assert.equal((await fetch(url + '/test', { method: 'POST', body: 'wrong' })).status, 415);
  const bad = new FormData(); bad.append('asset', '{bad');
  assert.equal((await fetch(url + '/test', { method: 'POST', body: bad })).status, 400);
});
