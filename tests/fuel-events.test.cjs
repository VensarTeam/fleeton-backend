const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createFuelEventService,normalizeFuelEvents}=require('../src/modules/fleetx/fuel-event.service');
const {tripDays,tripDayStart,rollingTripRange}=require('../src/modules/fleetx/trip.data');
const vehicle={id:'9007199254740993',vehicleNumber:'TR1',licensePlate:'PLATE',name:null};
const now=Date.parse('2026-12-20T12:00:00+05:30');
const input={vehicleNumber:'TR1',date:'2026-12-20'};
function alarm(time,kind='Fill',litres='50'){return {vehicleNumber:'TR1',vehicleId:vehicle.id,type:'FuelLevel',subType:kind,timeStamp:String(time),currentValue:litres,latitude:19,longitude:73,districtName:'Saved address'}}
function setup(){
 let time=now,offline=false,blocked;
 const rows=new Map(),calls=[];
 const repo={async vehicles(){return [vehicle]},async coverage(id,range){return tripDays(range).flatMap(day=>rows.has(day)?[{day,savedAt:rows.get(day).savedAt}]:[])},
 async read(id,range){return [...rows.values()].filter(row=>row.day>=range.from&&row.day<=range.to)},
 async save(id,day,payload,savedAt){assert.equal(id,vehicle.id);rows.set(day,{day,payload:structuredClone(payload),savedAt})}};
 const client={async get(path,params){calls.push({path,...params});if(blocked)await blocked;if(offline)throw Error('offline');
   const fill=alarm(params.from+1000),theft=alarm(params.from+2000,'Theft','-5');
   return {alarms:[fill,theft,fill],aggregations:[{type:'Fuel Fills',count:1},{type:'Fuel Thefts',count:1}]};}};
 return {service:createFuelEventService(client,repo,()=>time,async()=>{}),rows,calls,repo,client,offline(){offline=true},advance(ms){time+=ms},block(p){blocked=p}};
}
test('fuel events preserve exact IST times, volumes and deduplicate source events',()=>{
 const time=tripDayStart('2026-12-20')+1000,fill=alarm(time),theft=alarm(time+1000,'Theft','-10');
 const result=normalizeFuelEvents({alarms:[fill,fill,theft]},vehicle,'2026-12-20');
 assert.equal(result.alarms.length,2);assert.equal(result.alarms[1].litres,10);assert.equal(result.alarms[0].timeMs,time);assert.equal(result.alarms[0].location,'Saved address');
 assert.throws(()=>normalizeFuelEvents({alarms:[],aggregations:[{type:'total',count:5}]},vehicle,'2026-12-20'),/Truncated/);
 assert.throws(()=>normalizeFuelEvents({alarms:[{...fill,vehicleId:'2'}]},vehicle,'2026-12-20'),/mismatch/);
 assert.throws(()=>normalizeFuelEvents({alarms:[{...fill,timeStamp:'invalid'}]},vehicle,'2026-12-20'),/timestamp/);
 assert.throws(()=>normalizeFuelEvents({alarms:[],aggregations:[{type:'Fuel Fills',count:1}]},vehicle,'2026-12-20'),/Incomplete/);
});
test('a validated covering SQL source can seed individual days without mixing events or totals',()=>{
 const first=tripDayStart('2026-12-19'),next=tripDayStart('2026-12-20');
 const payload={alarms:[alarm(first+1000),alarm(next+1000)],aggregations:[{type:'total',count:2},{type:'Fuel Fills',count:2}]};
 const day=normalizeFuelEvents(payload,vehicle,'2026-12-20');assert.equal(day.alarms.length,1);assert.equal(day.alarms[0].timeMs,next+1000);
 assert.throws(()=>normalizeFuelEvents({...payload,aggregations:[{type:'total',count:3}]},vehicle,'2026-12-20'),/Truncated/);
});
test('automatic 30-day backfill checkpoints once per vehicle/day and reads all ranges offline',async()=>{
 const s=setup();await s.service.refreshRecent();assert.equal(s.rows.size,30);assert.equal(s.calls.length,30);
 assert.equal(s.calls[0].vehicleId,vehicle.id);assert.equal(s.calls[0].path,'/api/v1/alarms/');
 await s.service.refreshRecent();assert.equal(s.calls.length,30);
 s.offline();const range=rollingTripRange(now);const report=await s.service.read({vehicleNumber:'PLATE',from:range.from,to:range.to});
 assert.equal(report.alarms.length,60);assert.equal(report.fills,30);assert.equal(report.thefts,30);assert.equal(report._storage.pending,false);assert.equal(report._storage.coveredDays,30);
});
test('custom time windows count only events inside the exact requested timestamps',async()=>{
 const s=setup();await s.service.refreshRecent();const time=tripDayStart('2026-12-20');
 const report=await s.service.read({vehicleNumber:'TR1',from:String(time+1500),to:String(time+2500)});
 assert.equal(report.fills,0);assert.equal(report.thefts,1);assert.equal(report.alarms.length,1);
 await assert.rejects(s.service.read({...input,vehicleId:'2'}),/do not match/);
});
test('cold reads return pending promptly, share work, and never return zero as completed data',async()=>{
 const s=setup();let release;s.block(new Promise(r=>release=r));
 const report=await s.service.read(input);assert.equal(report._storage.pending,true);assert.equal(report.fills,null);assert.equal(report.thefts,null);
 await s.service.read(input);release();await s.service.drain();assert.equal(s.calls.length,1);
 assert.equal((await s.service.read(input)).fills,1);
});
test('failed refresh preserves saved events and failed days resume after restart',async()=>{
 const s=setup();await s.service.refreshRecent();s.advance(61000);s.offline();
 const report=await s.service.read(input);assert.equal(report.fills,1);assert.equal(report._storage.stale,true);await s.service.drain();
 const again=await s.service.read(input);assert.equal(again._storage.savedAt,report._storage.savedAt);await s.service.drain();assert.equal(s.rows.size,30);
 s.rows.delete('2026-12-18');const resumed=createFuelEventService({async get(){return {alarms:[]}}},s.repo,()=>now+61000,async()=>{});
 await resumed.refreshRecent();assert.equal(s.rows.size,30);const empty=await resumed.read({vehicleNumber:'TR1',date:'2026-12-18'});
 assert.equal(empty._storage.pending,false);assert.equal(empty.fills,0);assert.equal(empty.thefts,0);
});
test('fuel trace and fuel event routes are authenticated and never delegate to legacy Fleetx history',async()=>{
 const express=require('express');const {createFleetxRouter}=require('../src/modules/fleetx/fleetx.routes');
 const app=express(),stored={_storage:{source:'database',pending:true,retryAfter:5}};
 app.use(createFleetxRouter(undefined,(req,res,next)=>req.headers.authorization==='Bearer test'?next():res.sendStatus(401),undefined,
   {async history(){throw Error('legacy history must not run')}},undefined,{async read(){return {...stored,points:[]}}},{async read(){return {...stored,alarms:[],fills:null,thefts:null}}}));
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
 try{for(const path of ['/fuel-trace','/history/fuel-events']){const url='http://127.0.0.1:'+server.address().port+path;
   assert.equal((await fetch(url)).status,401);const response=await fetch(url,{headers:{Authorization:'Bearer test'}});assert.equal(response.status,202);assert.equal(response.headers.get('retry-after'),'5');assert.equal((await response.json())._storage.source,'database');
 }}finally{await new Promise(r=>server.close(r))}
});
