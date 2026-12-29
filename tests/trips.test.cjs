const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createTripService}=require('../src/modules/fleetx/trip.service');
const {normalizeTrips,rollingTripRange,tripRange,tripDays,tripDayStart,missingTripWindows}=require('../src/modules/fleetx/trip.data');
const vehicle={id:'9007199254740993',vehicleNumber:'TR1',licensePlate:'PLATE-1',name:'Tipper'};
const now=Date.parse('2026-12-20T12:00:00+05:30');
const today={vehicleNumber:'TR1',from:'2026-12-20',to:'2026-12-20'};
function row(id,start,end){return {vehicleId:vehicle.id,vehicleNumber:'TR1',tripId:id,sDate:start,...(end?{eDate:end}:{}),tOdo:'12.5',tFuel:'999',sLat:18,sLon:73,eLat:19,eLon:74,sAddress:'Origin',eAddress:'Destination'}}
function setup(){
  let time=now,offline=false;
  const data=[row('old','2026-12-19 09:00:00','2026-12-19 10:00:00'),row('done','2026-12-20 09:00:00','2026-12-20 10:00:00'),row('ongoing','2026-12-20 11:00:00')];
  const stored=new Map(),coverage=new Map(),requests=[],saves=[];
  const repo={
    async vehicles(){return [vehicle]},
    async coverage(id,range){return tripDays(range).flatMap(day=>coverage.has(id+day)?[{day,savedAt:coverage.get(id+day)}]:[])},
    async save(v,range,rows){
      let inserted=0,updated=0;
      for(const item of rows){const key=v.id+item.key,prior=stored.get(key);if(!prior){inserted++;stored.set(key,structuredClone(item))}else if(item.endMs!==null||prior.endMs===null){updated++;stored.set(key,structuredClone(item))}}
      for(const day of tripDays(range))coverage.set(v.id+day,new Date(time));
      saves.push({range,rows});return {received:rows.length,inserted,updated};
    },
    async read(id,range){return [...stored.values()].filter(row=>row.startMs>=range.start&&row.startMs<=range.end).sort((a,b)=>b.startMs-a.startMs)},
    async dailyFuel(){return new Map([['2026-12-20',20],['2026-12-19',15]])},
  };
  const client={async get(path,params){
    requests.push({path,...params});if(offline)throw Error('upstream unavailable');
    assert.equal(path,'/api/v1/trips/byNumber');
    return data.filter(row=>{const t=Date.parse(row.sDate.replace(' ','T')+'+05:30');return t>=params.from&&t<=params.to});
  }};
  return {service:createTripService(client,repo,()=>time,async()=>[]),repo,client,data,stored,coverage,requests,saves,
    offline(){offline=true},advance(ms){time+=ms}};
}

test('trip windows follow IST, bound ranges, and resume only missing/stale date groups',()=>{
  const range=rollingTripRange(Date.parse('2026-12-31T20:00:00Z'));
  assert.equal(range.from,'2026-12-03');assert.equal(range.to,'2027-01-01');assert.equal(tripDays(range).length,30);
  assert.throws(()=>tripRange({...today,from:'2026-10-01'},now),/31 trip days/);
  assert.throws(()=>tripRange({...today,to:'2027-01-01'},now),/31 trip days/);
  const three=tripRange({...today,from:'2026-12-18'},now);
  const windows=missingTripWindows(three,[{day:'2026-12-19',savedAt:new Date(now)}],now);
  assert.deepEqual(windows.map(w=>[w.from,w.to]),[['2026-12-18','2026-12-18'],['2026-12-20','2026-12-20']]);
});
test('trip normalization preserves string IDs, IST times and stable ongoing identities',()=>{
  const ongoing=row('uuid-trip','2026-12-20 11:00:00'),done={...ongoing,eDate:'2026-12-20 11:30:00'};
  const one=normalizeTrips([ongoing],vehicle)[0],two=normalizeTrips([done],vehicle)[0];
  assert.equal(one.key,two.key);assert.equal(one.sourceId,'uuid-trip');assert.equal(one.endMs,null);
  assert.equal(two.endMs,Date.parse('2026-12-20T11:30:00+05:30'));assert.equal(two.distance,12.5);
  assert.equal(normalizeTrips([done,ongoing],vehicle).length,1);
  assert.equal(normalizeTrips([done,ongoing],vehicle)[0].endMs,two.endMs);
  assert.throws(()=>normalizeTrips([{...done,sDate:'invalid'}],vehicle),/invalid trip times/);
  assert.throws(()=>normalizeTrips([{...done,vehicleId:'2'}],vehicle),/identity/);
  assert.deepEqual(normalizeTrips([{...done,vehicleNumber:'OTHER'}],vehicle),[]);
  const missingId={...done,tripId:undefined};assert.equal(normalizeTrips([missingId],vehicle)[0].key,normalizeTrips([{...missingId,eDate:undefined}],vehicle)[0].key);
});
test('automatic backfill saves 30-day coverage without page visits and serves arbitrary ranges offline',async()=>{
  const state=setup();await state.service.refreshRecent();
  assert.equal(state.coverage.size,30);assert.equal(state.stored.size,3);assert.equal(state.requests.length,1);
  assert.equal(state.requests[0].from,rollingTripRange(now).start);
  state.offline();const report=await state.service.read(today);
  assert.equal(report.trips.length,2);assert.equal(report._storage.pending,false);assert.equal(report._storage.source,'database');
  assert.equal(report.trips[0].fuel,null);assert.equal(report.trips[0].dailyFuel,20);
  await state.service.refreshRecent();assert.equal(state.requests.length,1);assert.equal(state.stored.size,3);
});
test('minute refresh updates ongoing rows without duplicates and refreshes only recent days',async()=>{
  const state=setup();await state.service.refreshRecent();
  state.data[2].eDate='2026-12-20 11:30:00';state.advance(61000);
  await state.service.refreshRecent();assert.equal(state.stored.size,3);
  assert.equal(state.requests[1].from,tripDayStart('2026-12-19'));
  const report=await state.service.read(today);assert.ok(report.trips.every(trip=>trip.endMs!==null));
});
test('failed refresh preserves trip history and uncompleted windows resume after restart',async()=>{
  const state=setup();await state.service.sync(today);const size=state.stored.size;
  state.offline();state.advance(61000);
  const report=await state.service.read(today);assert.equal(report.trips.length,2);assert.equal(report._storage.stale,true);
  await state.service.drain();assert.equal(state.stored.size,size);assert.equal(state.coverage.size,1);
  const restarted=createTripService({async get(path,params){state.requests.push({path,...params});return []}},state.repo,()=>now);
  await restarted.refreshRecent();assert.equal(state.coverage.size,30);
  const last=state.requests.at(-1);assert.equal(last.to,tripDayStart('2026-12-20')-1);
});
test('missing coverage returns pending promptly while existing saved rows remain visible',async()=>{
  const state=setup();await state.service.sync(today);
  let release;const wait=new Promise(resolve=>{release=resolve});
  const service=createTripService({async get(){await wait;return []}},state.repo,()=>now);
  try{
    const result=await Promise.race([service.read({...today,from:'2026-12-19'}),new Promise((_,reject)=>setTimeout(()=>reject(Error('blocked on Fleetx')),100))]);
    assert.equal(result._storage.pending,true);assert.equal(result._storage.coveredDays,1);assert.equal(result.trips.length,2);
  }finally{release();await service.drain()}
});
test('concurrent trip syncs share one request and invalid payloads never mark coverage complete',async()=>{
  const state=setup();await Promise.all([state.service.sync(today),state.service.sync(today)]);assert.equal(state.requests.length,1);
  const broken=setup();broken.client.get=async()=>({error:'not a trip array'});
  await assert.rejects(broken.service.sync(today),/unexpected trip format/);assert.equal(broken.coverage.size,0);assert.equal(broken.stored.size,0);
});
test('trip HTTP routes require authentication and distinguish pending from empty data',async()=>{
  const express=require('express'),{once}=require('node:events'),{createFleetxRouter}=require('../src/modules/fleetx/fleetx.routes');
  const app=express();app.use(express.json());
  const service={async vehicles(){return []},async read(){return {trips:[],_storage:{source:'database',pending:true,retryAfter:3}}},async refreshRecent(){return {vehicles:3}},async sync(){return {received:2}}};
  app.use('/protected',createFleetxRouter(undefined,undefined,undefined,undefined,service));
  app.use('/test',createFleetxRouter(undefined,(_q,_s,next)=>next(),undefined,undefined,service));
  const server=app.listen(0,'127.0.0.1');await once(server,'listening');
  try{
    const url='http://127.0.0.1:'+server.address().port;
    assert.equal((await fetch(url+'/protected/trip-report')).status,401);
    assert.equal((await fetch(url+'/protected/sync/trips',{method:'POST'})).status,401);
    const response=await fetch(url+'/test/trip-report');assert.equal(response.status,202);assert.equal(response.headers.get('retry-after'),'3');
    assert.equal((await response.json())._storage.pending,true);
    assert.deepEqual(await(await fetch(url+'/test/trip-vehicles')).json(),{vehicles:[]});
  }finally{await new Promise(resolve=>server.close(resolve))}
});

test('trip scheduler starts automatically, skips overlap, waits at shutdown and stops its timer',async t=>{
  const {startFleetxTripSync}=require('../src/modules/fleetx/trip.scheduler');
  t.mock.timers.enable({apis:['setInterval']});
  let calls=0,release;
  const scheduler=startFleetxTripSync({refreshRecent(){calls++;return new Promise(resolve=>{release=()=>resolve({vehicles:1,from:'2026-11-21',to:'2026-12-20'})})}},{info(){},error(){}});
  assert.equal(calls,1);
  t.mock.timers.tick(180000);await new Promise(resolve=>setImmediate(resolve));assert.equal(calls,1);
  let stopped=false;const stopping=scheduler.stop().then(()=>{stopped=true});
  await new Promise(resolve=>setImmediate(resolve));assert.equal(stopped,false);
  release();await stopping;
  t.mock.timers.tick(60000);await new Promise(resolve=>setImmediate(resolve));assert.equal(calls,1);
});

test('trip save binds bigint vehicle IDs as strings and sends normalized JSON to the save procedure',async t=>{
  const db=require('../src/core/database/mssql.connection'),{tripRepository}=require('../src/modules/fleetx/trip.repository');
  const inputs=[];
  t.mock.method(db,'getMssqlPool',async()=>({request:()=>({
    input(name,type,value){inputs.push({name,type,value});return this},
    async execute(name){assert.equal(name,'dbo.Machinery_FleetX_SaveTrips');return {recordset:[{received:1,inserted:1,updated:0}]}},
  })}));
  const range=tripRange(today,now),rows=normalizeTrips([row('id','2026-12-20 09:00:00')],vehicle);
  await tripRepository.save(vehicle,range,rows);
  assert.equal(inputs.find(row=>row.name==='VehicleId').value,vehicle.id);
  assert.deepEqual(JSON.parse(inputs.find(row=>row.name==='RowsJson').value),rows);
});
