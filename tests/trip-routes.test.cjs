const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createTripRouteService}=require('../src/modules/fleetx/trip-route.service');
const {tripDays,tripDayStart}=require('../src/modules/fleetx/trip.data');
const vehicle={id:'9007199254740993',vehicleNumber:'TEST',licensePlate:'PLATE',name:null};
const now=Date.parse('2026-12-20T12:00:00+05:30');
const input={vehicleNumber:'TEST',date:'2026-12-20'};
function setup(){
 let time=now,offline=false,invalid=false,block;
 const days=new Map(),calls=[];
 const repo={async vehicles(){return [vehicle]},async coverage(id,range){return tripDays(range).flatMap(day=>days.has(day)?[{day,savedAt:days.get(day).savedAt}]:[])},
 async read(id,range){return [...days.values()].filter(row=>row.day>=range.from&&row.day<=range.to)},
 async save(id,day,points,savedAt){assert.equal(id,vehicle.id);days.set(day,{day,points,savedAt})}};
 const client={async get(path,params){calls.push({path,...params});if(block)await block;if(offline)throw Error('offline');if(invalid)return {};return [
   {vehicleNumber:'TEST',vehicleId:vehicle.id,latitude:19,longitude:73,timeStamp:String(params.from+1000),speed:'20',otherAttributes:{fuel:'100 L',ignition:'true'}},
   {vehicleNumber:'TEST',latitude:19.1,longitude:73.1,timeStamp:String(params.from+1000),speed:'25'},
   {vehicleNumber:'TEST',latitude:19.2,longitude:73.2,timeStamp:String(params.from+2000),speed:'30'},
   {vehicleNumber:'OTHER',latitude:1,longitude:2,timeStamp:String(params.from+3000)},
   {vehicleNumber:'TEST',latitude:0,longitude:0,timeStamp:String(params.from+4000)},
 ]}};
 return {service:createTripRouteService(client,repo,()=>time),days,calls,offline(){offline=true},invalid(){invalid=true},advance(ms){time+=ms},block(p){block=p}};
}
test('automatic rolling 30-day GPS backfill stores daily points, deduplicates and reuses saved days',async()=>{
 const s=setup();await s.service.refreshRecent();assert.equal(s.days.size,30);assert.equal(s.calls.length,30);
 assert.equal(s.calls[0].from,tripDayStart('2026-12-20'));assert.equal(s.days.get('2026-12-20').points.length,2);
 await s.service.refreshRecent();assert.equal(s.calls.length,30);
 s.offline();const result=await s.service.read(input);assert.equal(result._storage.pending,false);assert.equal(result.points.length,2);assert.equal(result._storage.source,'database');
});
test('SQL reads filter exact trip bounds across IST midnight without requesting per-trip GPS',async()=>{
 const s=setup();await s.service.refreshRecent();const from=tripDayStart('2026-12-19')+2000,to=tripDayStart('2026-12-20')+1000;
 const r=await s.service.read({vehicleNumber:'PLATE',from:String(from),to:String(to)});
 assert.deepEqual(r.points.map(p=>p.time),[from,to]);assert.equal(r._storage.coveredDays,2);assert.equal(s.calls.length,30);
});
test('missing coverage returns immediately, shares background work, and polls rather than reporting empty GPS',async()=>{
 const s=setup();let release;s.block(new Promise(resolve=>release=resolve));
 const r=await s.service.read(input);assert.equal(r._storage.pending,true);assert.equal(r._storage.retryAfter,5);
 await s.service.read(input);release();await s.service.drain();assert.equal(s.calls.length,1);
 assert.equal((await s.service.read(input))._storage.pending,false);
});
test('stale routes stay readable through Fleetx failures, retain timestamp, and avoid retry loops',async()=>{
 const s=setup();await s.service.refreshRecent();s.advance(61000);s.offline();
 const r=await s.service.read(input);assert.equal(r.points.length,2);assert.equal(r._storage.stale,true);assert.equal(r._storage.pending,false);
 await s.service.drain();const count=s.calls.length;const again=await s.service.read(input);await s.service.drain();
 assert.equal(s.calls.length,count);assert.equal(again._storage.savedAt,r._storage.savedAt);assert.equal(s.days.size,30);
});
test('invalid upstream responses never checkpoint missing days; invalid vehicles/ranges are rejected',async()=>{
 const s=setup();s.invalid();await s.service.read(input);await s.service.drain();assert.equal(s.days.size,0);
 assert.equal((await s.service.read(input))._storage.pending,true);
 await assert.rejects(s.service.read({...input,vehicleNumber:'unknown'}),/uniquely/);
 await assert.rejects(s.service.read({...input,date:'2027-01-01'}),/31 trip days/);
});

test('successful empty GPS days are covered and failed backfills resume from saved days',async()=>{
 const days=new Map();let failDay='2026-12-18',calls=[];
 const repo={async vehicles(){return [vehicle]},async coverage(id,range){return tripDays(range).flatMap(day=>days.has(day)?[{day,savedAt:new Date(now)}]:[])},
 async read(){return [...days.values()]},async save(id,day,points,savedAt){days.set(day,{day,points,savedAt})}};
 const service=createTripRouteService({async get(path,params){const day=new Date(params.from+19800000).toISOString().slice(0,10);calls.push(day);if(day===failDay)throw Error('failed');return []}},repo,()=>now);
 await assert.rejects(service.refreshRecent());assert.equal(days.size,29);
 const result=await service.read(input);assert.equal(result._storage.pending,false);assert.deepEqual(result.points,[]);
 failDay='';calls=[];
 // Simulate restart: failure cooldown is process-local; successful checkpoints survive.
 const resumed=createTripRouteService({async get(path,params){calls.push(params.from);return []}},repo,()=>now);
 await resumed.refreshRecent();assert.equal(days.size,30);assert.equal(calls.length,1);assert.equal(calls[0],tripDayStart('2026-12-18'));
});

test('GPS playback API requires authentication and returns nonblocking pending metadata',async()=>{
 const express=require('express');const {createFleetxRouter}=require('../src/modules/fleetx/fleetx.routes');
 const app=express();let reads=0;const route={async read(){reads++;return {points:[],_storage:{source:'database',pending:true,retryAfter:5}}}};
 app.use(createFleetxRouter(undefined,(req,res,next)=>req.headers.authorization==='Bearer test'?next():res.sendStatus(401),undefined,undefined,undefined,route));
 const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
 try {const url='http://127.0.0.1:'+server.address().port+'/trip-route';assert.equal((await fetch(url)).status,401);assert.equal(reads,0);
 const response=await fetch(url,{headers:{Authorization:'Bearer test'}});assert.equal(response.status,202);assert.equal(response.headers.get('retry-after'),'5');assert.equal((await response.json())._storage.source,'database');
 }finally{await new Promise(resolve=>server.close(resolve))}
});

test('compressed SQL GPS transport preserves Unicode addresses, nulls and every telemetry point',async t=>{
 const {gzipSync}=require('node:zlib');const connection=require('../src/core/database/mssql.connection');
 const {tripRouteRepository}=require('../src/modules/fleetx/trip-route.repository');
 const points=[{time:1,lat:19,lng:73,fuel:100.25,ignition:true,address:'Saved location · भारत'},
   {time:2,lat:19.1,lng:73.1,fuel:null,ignition:null,address:null}];
 const request={input(){return this},async query(){return {recordset:[{day:'2026-12-20',savedAt:new Date(now),blob:gzipSync(Buffer.from(JSON.stringify(points),'utf16le'))}]}}};
 t.mock.method(connection,'getMssqlPool',async()=>({request(){return request}}));
 const result=await tripRouteRepository.readCompressed(vehicle.id,{from:'2026-12-20',to:'2026-12-20',start:0,end:2});
 assert.deepEqual(result[0].points,points);
});
