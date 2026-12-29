const DAY=86400000, OFFSET=19800000
function sensorTime(value) {
  if(typeof value==='number') return value<1e12?value*1000:value
  if(typeof value!=='string') return NaN
  if(/^\d{10,13}$/.test(value)) return sensorTime(Number(value))
  const stamp=value.replace(' ','T')
  return Date.parse(/(?:Z|[+-]\d{2}:\d{2})$/.test(stamp)?stamp:stamp+'+05:30')
}
function fuelValue(row) {
  const attrs=row.otherAttributes??{}
  if(String(attrs.isFuelValid).toLowerCase()==='false') return null
  for(const value of [attrs.fuel,attrs.FUEL_NORMALISED,attrs.FUEL_INSTANT]) {
    if(!/^\d+(?:\.\d+)?\s*L?$/i.test(String(value).trim())) continue
    const litres=parseFloat(value)
    if(Number.isFinite(litres))return litres
  }
  return null
}
const dayOf=time=>new Date(time+OFFSET).toISOString().slice(0,10)
const round=value=>Math.round((value+Number.EPSILON)*100)/100

function sensorConsumption(range,vehicleNumber,raw,alarmReport) {
  const samples=new Map()
  for(const row of raw) {
    const time=sensorTime(row.timeStamp),fuel=fuelValue(row)
    if(row.vehicleNumber===vehicleNumber&&time>=range.start&&time<=range.end&&fuel!==null)samples.set(time,{time,fuel})
  }
  const readings=[...samples.values()].sort((a,b)=>a.time-b.time)
  if(readings.length<2)return {days:[],total:null,opening:null,closing:null,filled:null}
  const first=readings[0],last=readings.at(-1)
  const fills=new Map()
  let rawFillCount=0
  for(const alarm of alarmReport.alarms??[]) {
    if(alarm.vehicleNumber!==vehicleNumber||alarm.type!=='FuelLevel'||alarm.subType?.trim().toLowerCase()!=='fill')continue
    rawFillCount++
    const time=sensorTime(alarm.timeStamp)
    if(time<first.time||time>last.time)continue
    const value=String(alarm.currentValue).trim()
    if(!/^-?\d+(?:\.\d+)?$/.test(value))return {days:[],total:null,opening:first.fuel,closing:last.fuel,filled:null}
    const key=alarm.id??JSON.stringify([time,alarm.currentValue])
    fills.set(key,{time,litres:Math.abs(Number(value))})
  }
  const reported=alarmReport.aggregations?.find(row=>row.type==='Fuel Fills')?.count
  if(reported!=null&&reported!==rawFillCount)return {days:[],total:null,opening:first.fuel,closing:last.fuel,filled:null}
  const byDay=new Map()
  for(const sample of readings) {
    const date=dayOf(sample.time)
    const group=byDay.get(date)??[];group.push(sample);byDay.set(date,group)
  }
  const fillDays=new Map()
  for(const fill of fills.values()) {const day=dayOf(fill.time);fillDays.set(day,(fillDays.get(day)??0)+fill.litres)}
  const days=[]
  let opening=first.fuel,priorDate
  for(const [date,points] of byDay) {
    // Do not bridge a full day of missing sensor data.
    if(priorDate&&Date.parse(date)-Date.parse(priorDate)>DAY) return {days:[],total:null,opening:first.fuel,closing:last.fuel,filled:null}
    const closing=points.at(-1).fuel,filled=fillDays.get(date)??0
    const litres=opening+filled-closing
    if(litres<0)return {days:[],total:null,opening:first.fuel,closing:last.fuel,filled:null}
    days.push({date,litres,openingLitres:round(opening),closingLitres:round(closing),filledLitres:round(filled)})
    opening=closing;priorDate=date
  }
  const filled=[...fills.values()].reduce((sum,fill)=>sum+fill.litres,0)
  return {days,total:round(first.fuel+filled-last.fuel),opening:round(first.fuel),closing:round(last.fuel),filled:round(filled),startMs:first.time,endMs:last.time}
}

// A balance needs the first/last valid reading per IST day, not every GPS attribute.
function sensorBounds(range, vehicleNumber, rows) {
  const days = new Map()
  for (const row of rows) {
    const time = sensorTime(row.timeStamp), fuel = fuelValue(row)
    if (row.vehicleNumber !== vehicleNumber || !Number.isFinite(time) || time < range.start || time > range.end || fuel === null) continue
    const day = dayOf(time), bounds = days.get(day) || [null, null]
    const sample = { vehicleNumber, timeStamp: time, otherAttributes: { fuel } }
    if (!bounds[0] || time <= bounds[0].timeStamp) bounds[0] = sample
    if (!bounds[1] || time >= bounds[1].timeStamp) bounds[1] = sample
    days.set(day, bounds)
  }
  return [...days.values()].flat()
}
module.exports = { sensorTime, sensorConsumption, sensorBounds }

