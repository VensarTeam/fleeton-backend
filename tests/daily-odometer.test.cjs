const {test}=require('node:test');
const assert=require('node:assert/strict');
const {odometerBounds,getDailyOdometerReport}=require('../src/modules/fleetx/fuel/dailyOdometer.js');
const {createFuelService,fuelQuery}=require('../src/modules/fleetx/fuel.service');
const start=Date.parse('2026-12-29T00:00:00+05:30'),end=start+86400000-1;

test('daily odometer uses the latest valid reading, not the maximum or distance travelled',()=>{
 const rows=[
  {vehicleNumber:'OTHER',timeStamp:start+7000,totalOdometer:99999},
  {vehicleNumber:'TR8237',timeStamp:end+1,totalOdometer:99999},
  {vehicleNumber:'TR8237',timeStamp:start+4000,totalOdometer:5100},
  {vehicleNumber:'TR 8237',timeStamp:start+6000,totalOdometer:'5099.25'},
  {vehicleNumber:'TR8237',timeStamp:start+7000,totalOdometer:-1},
  {vehicleNumber:'TR8237',timeStamp:start+8000,totalOdometer:null},
 ];
 assert.deepEqual(odometerBounds({start,end},'TR8237',rows),[{vehicleNumber:'TR8237',timeStamp:start+6000,totalOdometer:5099.25}]);
});

test('odometer is available without fuel/GPS, preserves zero and supports the telemetry fallback',()=>{
 assert.equal(odometerBounds({start,end},'EX103',[{vehicleNumber:'EX103',timeStamp:start,totalOdometer:0}])[0].totalOdometer,0);
 assert.equal(odometerBounds({start,end},'EX103',[{vehicleNumber:'EX103',timeStamp:start,totalOdometer:null,otherAttributes:{odometer:'82.05'}}])[0].totalOdometer,82.05);
 assert.equal(odometerBounds({start,end},'TR8237',[{vehicleNumber:'TR8237',timeStamp:start,totalOdometer:0,otherAttributes:{odometer:'4857.089'}}])[0].totalOdometer,4857.089);
 assert.deepEqual(odometerBounds({start,end},'EX103',[{vehicleNumber:'EX103',timeStamp:start,totalOdometer:''}]),[]);
});

for(const vehicle of ['EX103','TR1616','TR8237','MH12AB1234']){
 test(`${vehicle}: inclusive daily values across a year boundary and missing days`,async()=>{
  const first=Date.parse('2026-12-31T00:00:00+05:30'),calls=[];
  const result=await getDailyOdometerReport({start:first,end:first+3*86400000-1},vehicle,async(path,{params})=>{
   calls.push(params);
   if(calls.length===2)return [];
   return [{vehicleNumber:vehicle,timeStamp:params.to,totalOdometer:1000+calls.length}];
  });
  assert.deepEqual(result.days.map(row=>[row.date,row.odometer]),[['2026-12-31',1001],['2027-01-01',null],['2027-01-02',1003]]);
  assert.equal(calls.length,3);
  assert.ok(calls.every(params=>params.vehicleNumber===vehicle&&params.to-params.from===86400000-1));
 });
}

test('odometer reports prepare automatically and persist compact readings, separate from fuel data',async()=>{
 const snapshots=new Map(),writes=[],calls=[];
 const repo={async read(kind,key){return snapshots.get(kind+key)},async save(row){writes.push(row);snapshots.set(row.kind+row.key,{payload:row.payload,savedAt:new Date(end)})},async recentQueries(){return []}};
 const service=createFuelService({async get(path,params){calls.push(path);return [{vehicleNumber:params.vehicleNumber,timeStamp:start,totalOdometer:2000},{vehicleNumber:params.vehicleNumber,timeStamp:end,totalOdometer:2012.34}]}},repo,()=>end);
 const query={from:'2026-12-29',to:'2026-12-29',view:'odometer',vehicleNumber:'TR1616'};
 const pending=await service.read(query);
 assert.equal(pending.pending,true);
 assert.deepEqual(pending.payload,{days:[]});
 assert.equal(pending.coveredDays,0);
 assert.equal(pending.totalDays,1);
 await service.drain();
 const ready=await service.read(query);
 assert.equal(ready.payload.days[0].odometer,2012.34);
 assert.equal(calls.length,1);
 const source=writes.find(row=>row.kind==='source');
 assert.equal(source.query.projection,'daily-odometer-v2');
 assert.equal(source.payload.length,1);
 assert.equal(source.payload[0].totalOdometer,2012.34);
 assert.notEqual(fuelQuery(query).key,fuelQuery({...query,vehicleNumber:'EX103'}).key);
 assert.throws(()=>fuelQuery({...query,vehicleNumber:undefined}),/Choose a vehicle/);
});

test('multi-day report exposes progress while the next day is loading',async()=>{
 let release,started;
 const hold=new Promise(resolve=>{release=resolve}),secondDay=new Promise(resolve=>{started=resolve});
 const snapshots=new Map();
 const repo={async read(kind,key){return snapshots.get(kind+key)},async save(row){snapshots.set(row.kind+row.key,{payload:row.payload,savedAt:new Date(end)})},async recentQueries(){return []}};
 let calls=0;
 const service=createFuelService({async get(path,params){if(++calls===2){started();await hold}return [{vehicleNumber:params.vehicleNumber,timeStamp:params.to,totalOdometer:2000+calls}]}},repo,()=>end);
 const query={from:'2026-12-28',to:'2026-12-29',view:'odometer',vehicleNumber:'TR8237'};
 try{
  await service.read(query);await secondDay;
  const pending=await service.read(query);
  assert.equal(pending.pending,true);
  assert.equal(pending.coveredDays,1);
  assert.equal(pending.totalDays,2);
  assert.equal(pending.payload.days[0].date,'2026-12-28');
 }finally{release();await service.drain()}
 assert.equal((await service.read(query)).payload.days.length,2);
});

test('a queued fuel report does not hold the odometer preparation queue',async()=>{
 let release,started;
 const hold=new Promise(resolve=>{release=resolve}),fuelStarted=new Promise(resolve=>{started=resolve});
 const fuel={from:'2026-12-29',to:'2026-12-29',view:'vehicles'},fuelKey=fuelQuery(fuel).key;
 const snapshots=new Map();
 const repo={async read(kind,key){if(kind==='report'&&key===fuelKey){started();await hold;return {payload:{readings:[],purchases:[]},savedAt:new Date(end)}}return snapshots.get(kind+key)},async save(row){snapshots.set(row.kind+row.key,{payload:row.payload,savedAt:new Date(end)})},async recentQueries(){return []}};
 const service=createFuelService({async get(path,params){return [{vehicleNumber:params.vehicleNumber,timeStamp:params.to,totalOdometer:88}]}},repo,()=>end);
 const fuelJob=service.sync(fuel);await fuelStarted;
 let timer;
 try{
  const ready=await Promise.race([service.sync({...fuel,view:'odometer',vehicleNumber:'EX103'}),new Promise((_,reject)=>{timer=setTimeout(()=>reject(Error('Odometer waited behind fuel report')),200)})]);
  assert.equal(ready.payload.days[0].odometer,88);
 }finally{clearTimeout(timer);release();await fuelJob}
});
