const { test } = require('node:test');
const assert = require('node:assert/strict');
const { createFuelService, fuelKey, fuelQuery } = require('../src/modules/fleetx/fuel.service');
const { automaticFuelQueries, fuelReportTtl } = require('../src/modules/fleetx/fuel.presets');

const input = { from: '2026-12-20', to: '2026-12-20', view: 'vehicles' };
const clock = Date.parse('2026-12-20T12:00:00+05:30');
function setup() {
  let time = clock;
  let offline = false;
  const rows = new Map(), calls = [], writes = [];
  const repo = {
    async read(kind, key) { return rows.get(kind + key); },
    async save(data) {
      writes.push(data);
      rows.set(data.kind + data.key, { payload: structuredClone(data.payload), savedAt: data.savedAt ?? new Date(time) });
    },
    async recentQueries() { return []; },
  };
  const client = { async get(path) {
    calls.push(path);
    if (offline) throw new Error('upstream unavailable');
    if (path.includes('vehicles/search')) return { content: [{ id: 1, licensePlate: 'EX103', fuelType: 'Diesel' }], totalPages: 1, last: true };
    if (path.includes('fuel_entries')) return { content: [{ id: 9, date: '2026-12-20', vehicleId: 1, quantity: 50, totalAmount: 4500 }], totalPages: 1, last: true };
    if (path.includes('raw-data')) return [
      { vehicleNumber: 'EX103', timeStamp: '2026-12-20 00:00:00', otherAttributes: { fuel: 100 } },
      { vehicleNumber: 'EX103', timeStamp: '2026-12-20 12:00:00', latitude: 10, address: 'unused GPS attributes', otherAttributes: { fuel: 95, otherData: 'x'.repeat(1000) } },
      { vehicleNumber: 'EX103', timeStamp: '2026-12-20 23:59:00', otherAttributes: { fuel: 80 } },
    ];
    if (path.includes('/alarms/')) return { alarms: [] };
    if (path.includes('analytics/account')) return [{ vehicleId: 1, vehicleNumber: 'EX103', totalOdometer: 100 }];
    if (path.includes('day-wise')) return [{ date: '2026-12-20', totalOdometer: 100 }];
    throw new Error('Unexpected endpoint');
  } };
  return { service: createFuelService(client, repo, () => time), rows, calls, writes,
    offline() { offline = true; }, advance(ms) { time += ms; } };
}

test('fuel query rejects invalid dates/views and canonicalizes equivalent IST ranges', () => {
  assert.throws(() => fuelQuery({ ...input, to: '2026-02-30' }), /valid fuel date/);
  assert.throws(() => fuelQuery({ ...input, to: '2027-01-25' }), /valid fuel date/);
  assert.throws(() => fuelQuery({ ...input, view: '../live' }), /Unsupported/);
  const first = fuelQuery(input);
  assert.equal(fuelQuery(first.query).key, first.key);
  assert.equal(fuelKey('/a', { x: 1, y: 2 }), fuelKey('/a', { y: 2, x: 1 }));
});

test('distance-only analytics finish while a fuel report is still being prepared', async () => {
  const state=setup();
  const reportKey=fuelQuery(input).key;
  let release,started;
  const blocked=new Promise(resolve=>{release=resolve});
  const entered=new Promise(resolve=>{started=resolve});
  // Hold the main report job to model a long fuel preparation operation.
  const rows=state.rows;
  const repo={
    async read(kind,key){if(kind==='report'&&key===reportKey){started();await blocked}return rows.get(kind+key)},
    async save(data){rows.set(data.kind+data.key,{payload:structuredClone(data.payload),savedAt:new Date(clock)})},
    async recentQueries(){return []},
  };
  const calls=[];
  const client={async get(path){
    calls.push(path);
    if(path.includes('analytics/account'))return [{vehicleNumber:'EX103',totalOdometer:125}];
    if(path.includes('vehicles/search')||path.includes('fuel_entries'))return {content:[],totalPages:0,last:true};
    throw Error('Unexpected source '+path);
  }};
  const service=createFuelService(client,repo,()=>clock);
  const heavy=service.sync(input);
  await entered;
  let timer;
  try{
    const distance=await Promise.race([
      service.sync({...input,view:'analytics',vehiclesOnly:'1',consumption:'0'}),
      new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Distance blocked behind fuel preparation')),2000)}),
    ]);
    assert.equal(distance.payload.vehicles[0].distance,125);
    assert.deepEqual(calls,['/api/v1/analytics/account/vehicle/']);
  }finally{clearTimeout(timer);release();await heavy}
});

test('automatic windows match Today, 7 days and 30 days across IST midnight and year boundaries', () => {
  const plan=automaticFuelQueries(Date.parse('2026-12-31T20:00:00Z'));
  assert.equal(plan.length,12);
  assert.deepEqual(plan.slice(0,3),[
    {from:'2027-01-01',to:'2027-01-01',view:'vehicles'},
    {from:'2026-12-26',to:'2027-01-01',view:'vehicles'},
    {from:'2026-12-03',to:'2027-01-01',view:'vehicles'},
  ]);
  for(const view of ['vehicles','analytics','summary','consumption']) assert.equal(plan.filter(query=>query.view===view).length,3);
  const day=86400000;
  assert.equal(fuelReportTtl(clock,clock+day-1,clock),60000);
  assert.equal(fuelReportTtl(clock-6*day,clock+day-1,clock),300000);
  assert.equal(fuelReportTtl(clock-29*day,clock+day-1,clock),300000);
});

test('automatic warmup saves every preset without a page request, then serves all three offline', async () => {
  const state=setup();
  await state.service.refreshRecent();
  assert.equal(state.writes.filter(row=>row.kind==='report').length,12);
  const calls=state.calls.length;
  state.offline();
  for(const query of automaticFuelQueries(clock)) {
    const response=await state.service.read(query);
    assert.equal(response.pending,undefined);
    assert.equal(response.stale,false);
  }
  assert.equal(state.calls.length,calls);
  const count=state.rows.size;
  await state.service.refreshRecent();
  assert.equal(state.rows.size,count);
  assert.equal(state.calls.length,calls);
});

test('30-day backfill resumes from saved daily sources after a mid-range failure', async () => {
  const query=automaticFuelQueries(clock).find(row=>row.view==='vehicles'&&row.from==='2026-11-21');
  assert.ok(query);
  const start=fuelQuery(query).range.start;
  const rows=new Map(),rawCalls=new Map();
  const repo={async read(kind,key){return rows.get(kind+key)},async save(data){rows.set(data.kind+data.key,{payload:structuredClone(data.payload),savedAt:new Date(clock)})},async recentQueries(){return []}};
  let failed=false;
  const client={async get(path,params){
    if(path.includes('vehicles/search'))return {content:[{id:1,licensePlate:'EX103'}],totalPages:1,last:true};
    if(path.includes('fuel_entries'))return {content:[],totalPages:0,last:true};
    if(path.includes('alarms'))return {alarms:[]};
    if(path.includes('raw-data')){
      const index=Math.round((params.from-start)/86400000);
      rawCalls.set(index,(rawCalls.get(index)||0)+1);
      if(index===14&&!failed){failed=true;throw Error('temporary upstream failure')}
      return [{vehicleNumber:'EX103',timeStamp:params.from,otherAttributes:{fuel:1000-index*10}},
        {vehicleNumber:'EX103',timeStamp:params.to,otherAttributes:{fuel:995-index*10}}];
    }
    throw Error('Unexpected endpoint');
  }};
  const service=createFuelService(client,repo,()=>clock);
  await assert.rejects(service.sync(query));
  assert.equal(rows.has('report'+fuelQuery(query).key),false);
  await service.sync(query);
  assert.equal((await service.read(query)).payload.readings.length,30);
  assert.equal(rawCalls.get(0),1);
  assert.equal(rawCalls.get(14),2);
  assert.equal([...rawCalls.values()].reduce((sum,count)=>sum+count,0),31);
});

test('preset summary and consumption are built from saved vehicle data without Fleetx', async () => {
  const state=setup();
  await state.service.sync(input);
  const calls=state.calls.length;
  state.offline();
  const summary=await state.service.sync({...input,view:'summary'});
  const consumed=await state.service.sync({...input,view:'consumption'});
  assert.equal(summary.payload.days[0].dieselLitres,20);
  assert.equal(summary.payload.days[0].dieselSpend,4500);
  assert.equal(consumed.payload.litres,20);
  assert.equal(state.calls.length,calls);
});

test('concurrent requests persist source data and share one DB-backed report; repeat reads make no upstream calls', async () => {
  const state = setup();
  await Promise.all([state.service.sync(input), state.service.sync(input)]);
  const [one, two] = await Promise.all([state.service.read(input), state.service.read(input)]);
  assert.deepEqual(one.payload, two.payload);
  assert.equal(one.payload.readings[0].litres, 20);
  assert.equal(one.payload.purchases[0].spend, 4500);
  assert.equal(state.writes.filter(row => row.kind === 'report').length, 1);
  assert.equal(state.writes.filter(row => row.kind === 'source').length, 4);
  const before = state.calls.length;
  state.offline();
  assert.deepEqual((await state.service.read(input)).payload, one.payload);
  assert.equal(state.calls.length, before);
  assert.equal(one.stale, false);
});

test('refresh replaces existing keys and preserves the last DB report on upstream failure', async () => {
  const state = setup();
  await state.service.sync(input);
  const first = await state.service.read(input);
  const count = state.rows.size;
  state.advance(61000);
  await state.service.read(input);
  assert.equal(state.rows.size, count);
  state.advance(61000);
  state.offline();
  const reportWrites = state.writes.filter(row => row.kind === 'report').length;
  const stored = await state.service.read(input);
  assert.equal(stored.stale, true);
  assert.deepEqual(stored.payload, first.payload);
  assert.equal(state.writes.filter(row => row.kind === 'report').length, reportWrites);
  await state.service.drain();
});

test('analytics and consumption reuse persisted sensor sources across views', async () => {
  const state = setup();
  await state.service.sync(input);
  await state.service.sync({ ...input, view: 'analytics' });
  const report = await state.service.read({ ...input, view: 'analytics' });
  assert.equal(report.payload.vehicles[0].consumed, 20);
  assert.equal(report.payload.vehicles[0].mileage, 5);
  assert.equal((await state.service.read({ ...input, view: 'consumption' })).payload.litres, 20);
  assert.equal(state.calls.filter(path => path.includes('raw-data')).length, 1);
});

test('failed initial sync never persists an incomplete analytics report', async () => {
  const state = setup();
  state.offline();
  const response = await state.service.read({ ...input, view: 'analytics' });
  assert.equal(response.pending, true);
  await state.service.drain();
  assert.equal(state.writes.filter(row => row.kind === 'report').length, 0);
});

test('cold range reads return immediately even when upstream work is blocked', async () => {
  let release;
  const blocked = new Promise(resolve => { release = resolve; });
  const repo = { async read() {}, async save() {}, async recentQueries() { return []; } };
  const service = createFuelService({ async get() { await blocked; throw Error('offline'); } }, repo);
  try {
    const result = await Promise.race([
      service.read(input),
      new Promise((_, reject) => setTimeout(() => reject(Error('Page waited for upstream')), 100)),
    ]);
    assert.equal(result.pending, true);
    assert.equal(result.savedAt, null);
    assert.deepEqual(result.payload, {readings:[],purchases:[]});
  } finally { release(); await service.drain(); }
});

test('HTTP cold report returns 202 and retry metadata rather than a completed empty report', async () => {
  const express = require('express');
  const { once } = require('node:events');
  const { createFleetxRouter } = require('../src/modules/fleetx/fleetx.routes');
  const app = express();
  app.use('/fleetx',createFleetxRouter(undefined,(_req,_res,next)=>next(),undefined,{
    read:async()=>({payload:{readings:[],purchases:[]},savedAt:null,stale:true,pending:true,retryAfter:3}),
  }));
  const server=app.listen(0,'127.0.0.1');
  await once(server,'listening');
  try {
    const response=await fetch('http://127.0.0.1:'+server.address().port+'/fleetx/fuel-report');
    assert.equal(response.status,202);
    assert.equal(response.headers.get('Retry-After'),'3');
    const data=await response.json();
    assert.equal(data._storage.pending,true);
    assert.equal(data._storage.savedAt,null);
  } finally { await new Promise(resolve=>server.close(resolve)); }
});

test('fuel sync persists compact sensor bounds while preserving consumption', async () => {
  const state = setup();
  await state.service.sync(input);
  const source = state.writes.find(row => row.path.includes('raw-data'));
  assert.equal(source.query.projection, 'daily-fuel-bounds-v1');
  assert.equal(source.payload.length, 2);
  assert.deepEqual(Object.keys(source.payload[0]).sort(), ['otherAttributes','timeStamp','vehicleNumber']);
  assert.equal((await state.service.read(input)).payload.readings[0].litres,20);
});

test('saved source data rebuilds missing reports offline without claiming a newer capture time', async () => {
  const state = setup();
  const first = await state.service.sync(input);
  const canonical = fuelQuery(input);
  state.rows.delete('report' + canonical.key);
  state.advance(61000);
  state.offline();
  const rebuilt = await state.service.sync(input);
  assert.deepEqual(rebuilt.payload,first.payload);
  assert.equal(rebuilt.savedAt.getTime(),first.savedAt.getTime());
  assert.equal((await state.service.read(input)).stale,true);
  await state.service.drain();
});

test('fuel event histories are stored and repeated reads work offline', async () => {
  const state = setup();
  const query = { ...input, vehicleNumber: 'EX103', vehicleId: '1' };
  const first = await state.service.history('fuel-events', query);
  assert.deepEqual(first.payload, { alarms: [], fills: null, thefts: null });
  state.offline();
  assert.deepEqual((await state.service.history('fuel-events', query)).payload, first.payload);
  assert.equal(state.calls.length, 1);
  await assert.rejects(state.service.history('timeline', { ...query, to: '2027-02-01' }), /valid fuel/);
});

test('alerts rebuild from saved sources during an upstream cooldown without advancing capture time', async () => {
  const state = setup();
  const query = { ...input, vehicleNumber: 'EX103' };
  const first = await state.service.history('alerts', query);
  const canonical = fuelQuery({ ...query, view: 'vehicle-day' });
  state.rows.delete('report' + fuelKey('/history/alerts', canonical.query));
  state.advance(61000);
  state.offline();
  const rebuilt = await state.service.history('alerts', query);
  assert.deepEqual(rebuilt.payload, first.payload);
  assert.equal(rebuilt.savedAt.getTime(), first.savedAt.getTime());
});

test('daily sensor bounds preserve period balances and limit requests to one IST day', async () => {
  const { getFuelConsumption, fuelReportRange } = require('../src/modules/fleetx/fuel/fleetxFuelReports.js');
  const raw = [
    ['2026-12-20 00:00:00', 100], ['2026-12-20 12:00:00', 95], ['2026-12-20 23:59:00', 90],
    ['2026-12-21 00:01:00', 89], ['2026-12-21 12:00:00', 85], ['2026-12-21 23:59:00', 80],
  ].map(([timeStamp,fuel]) => ({ vehicleNumber:'EX103',timeStamp,otherAttributes:{fuel} }));
  let rawCalls = 0;
  const request = async (path, {params}) => {
    if (path.includes('vehicles/search')) return { content:[{id:1,licensePlate:'EX103'}],last:true,totalPages:1 };
    if (path.includes('raw-data')) { rawCalls++; assert.ok(params.to-params.from < 86400000); return raw; }
    if (path.includes('alarms')) return {alarms:[],aggregations:[{type:'Fuel Fills',count:0}]};
    throw Error('Unexpected request');
  };
  assert.equal((await getFuelConsumption(fuelReportRange('2026-12-20','2026-12-21'),request)).litres,20);
  assert.equal(rawCalls,2);
});

test('Fleetx rate limits start a cooldown without issuing repeated upstream requests', async t => {
  const { createFleetxClient } = require('../src/modules/fleetx/fleetx.client');
  const previous = process.env.FLEETX_ACCESS_TOKEN;
  process.env.FLEETX_ACCESS_TOKEN = 'test-token';
  t.after(() => { if (previous === undefined) delete process.env.FLEETX_ACCESS_TOKEN; else process.env.FLEETX_ACCESS_TOKEN = previous; });
  let requests = 0;
  const client = createFleetxClient(async () => { requests++; return new Response(null, { status:429,headers:{'Retry-After':'300'} }); });
  await assert.rejects(client.get('/api/v2/vehicles/search'), /request limit reached/);
  await assert.rejects(client.get('/api/v2/vehicles/search'), /cooling down/);
  assert.equal(requests,1);
});
