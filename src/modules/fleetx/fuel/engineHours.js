const {sensorTime}=require('./sensorFuelConsumption.js')
const DAY=86400000,OFFSET=19800000
const plate=value=>String(value??'').replace(/[^a-z0-9]/gi,'').toUpperCase()
function engineCounter(row){
  const value=row.otherAttributes?.totalWorkingHoursEM
  if(value==null||typeof value==='boolean'||!/^\d+(?:\.\d+)?$/.test(String(value).trim()))return null
  const ms=Number(value)
  return Number.isFinite(ms)&&ms>=0?ms:null
}
// Retain the latest counter independently of fuel/GPS validity; never sum lifetime readings.
function engineBounds(range,vehicle,rows){
  let latest,recorded
  for(const row of rows){
    const time=sensorTime(row.timeStamp)
    if(plate(row.vehicleNumber)!==plate(vehicle)||!Number.isFinite(time)||time<range.start||time>range.end)continue
    if(!latest||time>=latest.timeStamp)latest={vehicleNumber:vehicle,timeStamp:time,otherAttributes:{}}
    const ms=engineCounter(row)
    if(ms!==null&&(!recorded||time>=recorded.timeStamp))recorded={vehicleNumber:vehicle,timeStamp:time,otherAttributes:{totalWorkingHoursEM:ms}}
  }
  return recorded?[recorded]:latest?[latest]:[]
}
async function getEngineHours(range,vehicle,request){
  let end=range.end
  while(end>=range.start){
    const start=Math.max(range.start,Math.floor((end+OFFSET)/DAY)*DAY-OFFSET)
    const rows=await request('/api/v1/tp/vehicles/raw-data',{params:{vehicleNumber:vehicle,from:start,to:end}},'engine-hour counter')
    if(!Array.isArray(rows))throw new Error('Invalid engine-hour response.')
    const latest=engineBounds({start,end},vehicle,rows)[0]
    if(latest)return {vehicle,totalEngineMs:engineCounter(latest),recordedAt:engineCounter(latest)===null?null:latest.timeStamp,source:'totalWorkingHoursEM'}
    end=start-1
  }
  return {vehicle,totalEngineMs:null,recordedAt:null,source:'totalWorkingHoursEM'}
}
module.exports={engineCounter,engineBounds,getEngineHours}
