const {sensorTime}=require('./sensorFuelConsumption.js')
const DAY=86400000,OFFSET=19800000
const plate=value=>String(value??'').replace(/\s/g,'').toUpperCase()
function reading(row){
  // The telemetry field remains populated on vehicles whose aggregate field is a placeholder zero.
  for(const value of [row.otherAttributes?.odometer,row.totalOdometer]){
    if(value===null||value===undefined||typeof value==='boolean'||!/^\d+(?:\.\d+)?$/.test(String(value).trim()))continue
    const number=Number(value)
    if(Number.isFinite(number)&&number>=0)return number
  }
  return null
}
// Retain the last valid lifetime odometer per day, independently of fuel and GPS validity.
function odometerBounds(range,vehicleNumber,rows){
  const days=new Map()
  for(const row of rows){
    const time=sensorTime(row.timeStamp),odometer=reading(row)
    if(plate(row.vehicleNumber)!==plate(vehicleNumber)||!Number.isFinite(time)||time<range.start||time>range.end||odometer===null)continue
    const day=new Date(time+OFFSET).toISOString().slice(0,10),previous=days.get(day)
    if(!previous||time>=previous.timeStamp)days.set(day,{vehicleNumber,timeStamp:time,totalOdometer:odometer})
  }
  return [...days.values()].sort((a,b)=>a.timeStamp-b.timeStamp)
}
async function getDailyOdometerReport(range,vehicleNumber,request,onDay=()=>{}){
  const days=[]
  for(let from=range.start;from<=range.end;){
    const nextDay=Math.floor((from+OFFSET)/DAY)*DAY-OFFSET+DAY,to=Math.min(range.end,nextDay-1)
    const raw=await request('/api/v1/tp/vehicles/raw-data',{params:{from,to,vehicleNumber}},'daily odometer readings')
    if(!Array.isArray(raw))throw new Error('Invalid daily odometer response.')
    const latest=odometerBounds({start:from,end:to},vehicleNumber,raw).at(-1)
    const day={vehicle:vehicleNumber,date:new Date(from+OFFSET).toISOString().slice(0,10),odometer:latest?.totalOdometer??null,time:latest?.timeStamp??null}
    days.push(day)
    onDay(day)
    from=to+1
  }
  return {days}
}
module.exports={odometerBounds,getDailyOdometerReport}
