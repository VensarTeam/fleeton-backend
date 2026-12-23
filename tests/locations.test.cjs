const { test } = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');
const { createGetLocations } = require('../src/modules/locations/locations.controller');
const { withLocationCoordinates } = require('../src/modules/locations/location-coordinates');
const { errorHandler } = require('../src/middleware/error.middleware');

async function start(t, load) {
  const app = express();
  app.get('/api/v1/projects', createGetLocations('projects', load));
  app.get('/api/v1/locations', createGetLocations('locations', load));
  app.use(errorHandler);
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}/api/v1`;
}

test('projects and locations expose the same master using the original location identity', async t => {
  const records = [{ locationId: 46, name: 'Adriyala Longwall', shortName: 'Adriyala', isActive: true }];
  const origin = await start(t, async filter => { assert.deepEqual(filter, {}); return records; });
  for (const collection of ['projects', 'locations']) {
    const response = await fetch(`${origin}/${collection}`);
    assert.equal(response.status, 200);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.deepEqual(await response.json(), { success: true, [collection]: records });
  }
});

test('directory filters can be combined and false is preserved', async t => {
  const calls = [];
  const origin = await start(t, async filter => { calls.push(filter); return []; });
  const response = await fetch(`${origin}/projects?locationId=46&active=false&search=%20Head%20Office%20`);
  assert.deepEqual(await response.json(), { success: true, projects: [] });
  assert.deepEqual(calls[0], { locationId: 46, active: false, search: 'Head Office' });
  await fetch(`${origin}/locations?active=true`);
  assert.deepEqual(calls[1], { active: true });
  await fetch(`${origin}/locations?locationId=0`);
  assert.deepEqual(calls[2], { locationId: 0 });
});

test('invalid and repeated filters are rejected before database access', async t => {
  const origin = await start(t, async () => { assert.fail('Database must not be queried'); });
  for (const query of [
    'locationId=-1', 'locationId=abc', 'locationId=1.2', 'locationId=2147483648',
    'locationId=', 'locationId=1&locationId=2', 'active=1', 'active=True', 'active=true&active=false',
    'search=', 'search=%20', 'search=a&search=b', 'search=' + 'a'.repeat(201),
  ]) {
    const response = await fetch(`${origin}/locations?${query}`);
    assert.equal(response.status, 400, query);
    assert.equal((await response.json()).success, false);
  }
});

test('search content is passed as data and query errors use the standard safe response', async t => {
  const query = new URLSearchParams({ search: "' OR 1=1--%_" });
  const origin = await start(t, async filter => {
    assert.equal(filter.search, "' OR 1=1--%_");
    throw new Error('private database details');
  });
  t.mock.method(console, 'error', () => {});
  const response = await fetch(`${origin}/projects?${query}`);
  assert.equal(response.status, 500);
  assert.deepEqual(await response.json(), { success: false, message: 'Internal server error.' });
});


test('coordinate lookup preserves every location and all active points with a deterministic primary', () => {
  const locations = [{ locationId: 1, name: 'Office' }, { locationId: 2, name: 'Project' }];
  const tags = [
    { geoId: 1, locationId: 1, name: ' Gate ', latitude: 17.45, longitude: 78.36, isActive: 1 },
    { geoId: 3, locationId: 1, name: 'Inactive', latitude: 18, longitude: 79, isActive: 0 },
    { geoId: 2, locationId: 1, name: 'Office', latitude: 17.46, longitude: 78.37, isActive: 1 },
  ];
  const result = withLocationCoordinates(locations, tags);
  assert.equal(result.length, 2);
  assert.equal(result[0].latitude, 17.46);
  assert.equal(result[0].longitude, 78.37);
  assert.deepEqual(result[0].coordinates.map(point => point.geoId), [2, 1]);
  assert.equal(result[0].coordinates[1].name, 'Gate');
  assert.equal(result[1].latitude, null);
  assert.equal(result[1].longitude, null);
  assert.deepEqual(result[1].coordinates, []);
});

test('invalid or incomplete coordinate pairs stay missing; geographic zero is preserved', () => {
  const tags = [
    { latitude: null, longitude: 78 }, { latitude: 17, longitude: null },
    { latitude: 91, longitude: 78 }, { latitude: 17, longitude: -181 },
    { latitude: NaN, longitude: 78 }, { latitude: 17, longitude: Infinity },
  ].map((point, index) => ({ ...point, geoId: index + 1, locationId: 1, name: null, isActive: 1 }));
  assert.deepEqual(withLocationCoordinates([{ locationId: 1 }], tags)[0].coordinates, []);
  const zero = withLocationCoordinates([{ locationId: 1 }], [{ geoId: 1, locationId: 1, name: null, isActive: true, latitude: 0, longitude: 0 }])[0];
  assert.equal(zero.latitude, 0);
  assert.equal(zero.longitude, 0);
});
