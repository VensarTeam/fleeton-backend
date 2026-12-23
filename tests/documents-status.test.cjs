const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { documentStatus, assetDocumentStatus } = require('../src/modules/assets/documents-status');
const { createGetDocumentsStatus } = require('../src/modules/assets/documents-status.controller');
const { errorHandler } = require('../src/middleware/error.middleware');

test('expiry statuses cover past, today, 30 days and 31 days in UTC', () => {
  const asOf = '2026-12-23';
  for (const [date, days, status] of [
    ['2026-12-22', -1, 'Expired'], ['2026-12-23', 0, 'Expiring Soon'],
    ['2027-01-22', 30, 'Expiring Soon'], ['2027-01-23', 31, 'Valid'],
  ]) assert.deepEqual(documentStatus(date, asOf), { expiryDate: date, daysRemaining: days, status });
  assert.equal(documentStatus(new Date('2027-01-23T00:00:00Z'), asOf).status, 'Valid');
});

test('missing, sentinel and invalid dates are not recorded', () => {
  for (const value of [null, undefined, '', 'invalid', '2026-02-30', '1900-01-01', new Date('1900-01-01T00:00:00Z')]) {
    assert.deepEqual(documentStatus(value, '2026-12-23'), { expiryDate: null, daysRemaining: null, status: 'Not recorded' });
  }
});

test('five document types use composite asset identity despite repeated registrations', () => {
  const row = { category: ' LMV ', assetId: ' 5 ', registration: '5', InsuredUpto: '2027-01-23' };
  const asset = assetDocumentStatus(row, '2026-12-23');
  assert.equal(asset.assetKey, '["LMV","5"]');
  assert.equal(asset.documents.length, 5);
  assert.equal(asset.project, 'Unassigned');
  assert.equal(assetDocumentStatus({ ...row, project: ' Head Office ' }, '2026-12-23').project, 'Head Office');
  assert.equal(asset.documents[0].type, 'Insurance');
  assert.equal(asset.documents[0].status, 'Valid');
  assert.equal(asset.documents[4].status, 'Not recorded');
  assert.notEqual(asset.assetKey, assetDocumentStatus({ ...row, category: 'HCV' }, '2026-12-23').assetKey);
});

test('HTTP endpoint validates filters, returns empty lists and propagates query failures safely', async () => {
  const calls = [];
  const app = express();
  app.get('/api/v1/assets/documents-status', createGetDocumentsStatus(async filter => {
    calls.push(filter);
    if (filter.assetId === 'fail') throw new Error('private database error');
    return filter.assetId ? [] : [{ category: 'LMV', assetId: '5', registration: '5' }];
  }, () => new Date('2026-12-23T12:00:00Z')));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const url = `http://127.0.0.1:${server.address().port}/api/v1/assets/documents-status`;
  try {
    const response = await fetch(url);
    const body = await response.json();
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('cache-control'), 'no-store');
    assert.equal(body.asOf, '2026-12-23');
    assert.equal(body.assets[0].documents.length, 5);
    for (const query of ['?assetId=5', '?category=LMV', '?assetId=&category=LMV', '?assetId=5&assetId=6&category=LMV']) {
      assert.equal((await fetch(url + query)).status, 400);
    }
    assert.equal(calls.length, 1);
    const empty = await fetch(url + '?assetId=999&category=LMV');
    assert.deepEqual((await empty.json()).assets, []);
    assert.deepEqual(calls[1], { assetId: '999', category: 'LMV' });
    const projectOnly = await fetch(url + '?project=Head%20Office');
    assert.equal(projectOnly.status, 200);
    assert.deepEqual(calls.at(-1), { project: 'Head Office' });
    await fetch(url + '?assetId=5&category=LMV&project=Unassigned');
    assert.deepEqual(calls.at(-1), { assetId: '5', category: 'LMV', project: 'Unassigned' });
    const before = calls.length;
    for (const query of ['?project=', '?project=%20', '?project=A&project=B', '?project=' + 'a'.repeat(256)]) {
      assert.equal((await fetch(url + query)).status, 400);
    }
    assert.equal(calls.length, before);
    assert.equal((await fetch(url + '?assetId=fail&category=LMV')).status, 500);
  } finally { await new Promise(resolve => server.close(resolve)); }
});
