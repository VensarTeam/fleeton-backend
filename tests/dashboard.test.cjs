const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { buildDashboard } = require('../src/modules/dashboard/dashboard.service');
const { createGetDashboard } = require('../src/modules/dashboard/dashboard.controller');
const { errorHandler } = require('../src/middleware/error.middleware');
const asOf = '2026-12-23';
const locations = [{ locationId: 1, isActive: true }, { locationId: 2, isActive: false }, { locationId: 3, isActive: true }];
const asset = { assetId: '5', category: 'LMV', registration: '5', vehicleName: 'Car', locationId: 1, project: 'Site', status: 'A' };

test('dashboard aggregates inventory, allocation and document status without conflating registrations or project names', () => {
  const result = buildDashboard([
    { ...asset, InsuredUpto: '2026-12-22', TaxUpto: asOf },
    { ...asset, category: 'HCV', status: 'S', locationId: 2, FitnessUpto: '2027-01-23' },
    { ...asset, assetId: '6', status: null, locationId: null, project: null, PolutionUpto: '1900-01-01' },
  ], locations, asOf);
  assert.deepEqual(result.summary, {
    totalAssets: 3, activeAssets: 1, otherStatusAssets: 2, assignedAssets: 2, unassignedAssets: 1,
    projectsWithAssets: 2, categories: 2, documentRenewalAlerts: 2, assetsWithDocumentAlerts: 1,
  });
  // A null status does not count as active.
});

test('document counts, master totals and raw status codes remain consistent', () => {
  const result = buildDashboard([
    { ...asset, InsuredUpto: '2026-12-22', TaxUpto: asOf },
    { ...asset, category: 'HCV', status: 'S', locationId: 2, FitnessUpto: '2027-01-23' },
    { ...asset, assetId: '6', status: null, locationId: null, project: null, PolutionUpto: '1900-01-01' },
  ], locations, asOf);
  assert.equal(result.documents.total, 15);
  assert.equal(result.documents.expired, 1);
  assert.equal(result.documents.expiringSoon, 1);
  assert.equal(result.documents.valid, 1);
  assert.equal(result.documents.notRecorded, 12);
  assert.deepEqual(result.projectDirectory, { total: 3, active: 2 });
  assert.equal(result.projects.length, 3);
  assert.equal(result.projects.filter(p => p.name === 'Site').length, 2);
  assert.equal(result.projects.reduce((sum, p) => sum + p.assetCount, 0), 3);
  assert.equal(result.categories.reduce((sum, p) => sum + p.assetCount, 0), 3);
  assert.ok(result.assetStatuses.some(s => s.status === 'S' && s.count === 1));
  assert.equal(result.renewalAlerts.items[0].status, 'Expired');
  assert.ok(!('running' in result.summary));
});

test('empty scope returns zeros but retains global location master totals', () => {
  const result = buildDashboard([], locations, asOf);
  assert.equal(result.summary.totalAssets, 0);
  assert.equal(result.summary.projectsWithAssets, 0);
  assert.equal(result.documents.total, 0);
  assert.deepEqual(result.projects, []);
  assert.deepEqual(result.renewalAlerts.items, []);
  assert.equal(result.projectDirectory.total, 3);
});

test('renewal list is bounded while total counts include every alert', () => {
  const assets = Array.from({ length: 25 }, (_, index) => ({ ...asset, assetId: String(index), InsuredUpto: '2026-12-22' }));
  const result = buildDashboard(assets, locations, asOf);
  assert.equal(result.renewalAlerts.total, 25);
  assert.equal(result.renewalAlerts.items.length, 20);
  assert.equal(result.summary.assetsWithDocumentAlerts, 25);
  assert.equal(result.projects[0].assetsWithDocumentAlerts, 25);
});

test('project renewal vehicle counts count each asset once across multiple documents and respect project identity', () => {
  const result = buildDashboard([
    { ...asset, InsuredUpto: '2026-12-22', TaxUpto: asOf },
    { ...asset, assetId: '6', PermitUpto: '2027-01-22' },
    { ...asset, assetId: '7', InsuredUpto: '2027-02-01' },
    { ...asset, locationId: 2, InsuredUpto: '2026-12-22' },
    { ...asset, assetId: '8', locationId: null, project: null },
  ], locations, asOf);
  const first = result.projects.find(p => p.locationId === 1);
  assert.equal(first.renewalAlerts, 3);
  assert.equal(first.assetsWithDocumentAlerts, 2);
  assert.equal(result.projects.find(p => p.locationId === 2).assetsWithDocumentAlerts, 1);
  assert.equal(result.projects.find(p => p.locationId === null).assetsWithDocumentAlerts, 0);
  assert.equal(result.projects.reduce((sum, p) => sum + p.assetsWithDocumentAlerts, 0), result.summary.assetsWithDocumentAlerts);
});

test('HTTP endpoint validates filters and scopes data while preserving global master metadata', async t => {
  const calls = [];
  const app = express();
  app.get('/api/v1/dashboard', createGetDashboard(async filters => {
    calls.push(filters);
    return { assets: filters.locationId ? [] : [asset], locations };
  }, () => new Date(asOf + 'T12:00:00Z')));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const origin = `http://127.0.0.1:${server.address().port}/api/v1/dashboard`;
  const response = await fetch(origin);
  const body = await response.json();
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(body.dashboard.summary.totalAssets, 1);
  assert.equal(body.dashboard.asOf, asOf);
  for (const query of ['locationId=-1', 'locationId=2147483648', 'locationId=abc', 'locationId=1&locationId=2', 'category=', 'category=%20', 'category=A&category=B', 'category=' + 'a'.repeat(101)]) {
    assert.equal((await fetch(origin + '?' + query)).status, 400);
  }
  assert.equal(calls.length, 1);
  const scoped = await (await fetch(origin + '?locationId=46&category=%20LMV%20')).json();
  assert.deepEqual(calls[1], { locationId: 46, category: 'LMV' });
  assert.equal(scoped.dashboard.summary.totalAssets, 0);
  assert.equal(scoped.dashboard.projectDirectory.total, 3);
});
