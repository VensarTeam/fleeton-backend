const {test}=require('node:test')
const assert=require('node:assert/strict')
const {engineBounds,getEngineHours}=require('../src/modules/fleetx/fuel/engineHours')
const start=Date.parse('2027-01-01T00:00:00+05:30'),end=start+86400000-1
const row=(vehicle,time,ms)=>({vehicleNumber:vehicle,timeStamp:time,otherAttributes:{totalWorkingHoursEM:ms}})
test('lifetime engine counter uses last valid reading, never sum or machinery duration',async()=>{
 const rows=[row('EX103',start,4700000000),row('EX103',start+1000,'4770969990'),row('OTHER',end,9999999999),row('EX103',end,null),row('EX103',end+1,9999999999)]
 const result=await getEngineHours({start,end},'EX103',async()=>rows)
 assert.equal(result.totalEngineMs,4770969990)
 assert.equal(result.recordedAt,start+1000)
 assert.equal(engineBounds({start,end},'EX103',rows).length,1)
})
test('every vehicle and exact time boundary is respected, including zero and absent counters',async()=>{
 for(const vehicle of ['EX103','TR1616','TR8237']){
  const result=await getEngineHours({start,end:start+2000},vehicle,async()=>[row(vehicle,start+1000,0),row(vehicle,start+3000,100)])
  assert.equal(result.totalEngineMs,0)
 }
 const absent=await getEngineHours({start,end},'TR8237',async()=>[row('TR8237',start,null)])
 assert.equal(absent.totalEngineMs,null)
})
test('empty end day searches earlier selected days without reading outside range',async()=>{
 const calls=[]
 const result=await getEngineHours({start:start-86400000,end},'EX103',async(path,{params})=>{calls.push(params);return params.from===start?[]:[row('EX103',start-1000,123)]})
 assert.equal(result.totalEngineMs,123)
 assert.equal(calls.length,2)
 assert.equal(calls[1].from,start-86400000)
})

test('engine counter report is persisted, cached, and isolated by vehicle and selected end date',async()=>{
 const {createFuelService}=require('../src/modules/fleetx/fuel.service')
 const saved=new Map(),calls=[]
 const repo={read:async(kind,key)=>saved.get(kind+key),save:async row=>saved.set(row.kind+row.key,{payload:row.payload,savedAt:new Date(end)} )}
 const client={get:async(path,params)=>{calls.push(params);return [row(params.vehicleNumber,params.to-1000,params.vehicleNumber==='EX103'?4770969990:1206335000)]}}
 const service=createFuelService(client,repo,()=>end)
 const input={from:'2027-01-01',to:'2027-01-01',view:'engine-hours',vehicleNumber:'EX103'}
 assert.equal((await service.sync(input)).payload.totalEngineMs,4770969990)
 await service.sync(input)
 assert.equal(calls.length,1)
 assert.equal((await service.sync({...input,vehicleNumber:'TR1616'})).payload.totalEngineMs,1206335000)
 await service.sync({...input,from:'2026-12-31',to:'2026-12-31'})
 assert.equal(calls.length,3)
 assert.ok(calls[2].to<start)
})
