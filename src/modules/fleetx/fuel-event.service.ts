import { createHash } from 'node:crypto';
import { HttpError } from '../../core/http-error';
import { createFleetxClient } from './fleetx.client';
import { tripDay,tripDayStart,tripDayMs,tripDays,tripRange,rollingTripRange,type TripVehicle,type TripCoverage } from './trip.data';
import { fuelEventRepository,type FuelAlarm,type FuelEventPayload } from './fuel-event.repository';

export function normalizeFuelEvents(payload:unknown,vehicle:TripVehicle,day:string):FuelEventPayload {
  const data=payload as {alarms?:Record<string,unknown>[];aggregations?:{type:string;count:number}[];totalPages?:number;last?:boolean};
  if(!data || !Array.isArray(data.alarms) || data.totalPages && data.totalPages>1 || data.last===false) throw new Error('Incomplete Fleetx event response.');
  const total=data.aggregations?.find(row=>row.type==='total')?.count;
  if(typeof total==='number' && total>data.alarms.length) throw new Error('Truncated Fleetx event response.');
  const alarms=new Map<string,FuelAlarm>();
  for(const row of data.alarms) {
    if(!row || typeof row!=='object') throw new Error('Invalid Fleetx event.');
    if(row.vehicleNumber!==vehicle.vehicleNumber || row.vehicleId!=null && String(row.vehicleId)!==vehicle.id) throw new Error('Event vehicle mismatch.');
    const raw=String(row.timeStamp??'').trim().replace(' ','T');
    const timeMs=/^\d{13}$/.test(raw)?Number(raw):/^\d{10}$/.test(raw)?Number(raw)*1000:Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/.test(raw)?raw:raw+'+05:30');
    if(!Number.isFinite(timeMs)) throw new Error('Invalid Fleetx event timestamp.');
    const title=typeof row.type==='string'?row.type:'Vehicle alert',detail=String(row.subType??'');
    const key=createHash('sha256').update(JSON.stringify([vehicle.id,row.key??null,title,detail,timeMs,row.currentValue??null,row.latitude,row.longitude])).digest('hex');
    const lat=Number(row.latitude),lng=Number(row.longitude);
    const volume=/^-?\d+(?:\.\d+)?$/.test(String(row.currentValue))?Math.abs(Number(row.currentValue)):null;
    alarms.set(key,{key,title,detail,timeMs,litres:title==='FuelLevel'?volume:null,
      location:typeof row.address==='string'?row.address:typeof row.districtName==='string'?row.districtName:null,
      points:row.latitude!=null&&row.longitude!=null&&Number.isFinite(lat)&&Number.isFinite(lng)&&Math.abs(lat)<=90&&Math.abs(lng)<=180&&(lat!==0||lng!==0)?[{lat,lng}]:[]});
  }
  for(const [name,kind] of [['Fuel Fills','fill'],['Fuel Thefts','theft']]) {
    const declared=data.aggregations?.find(row=>row.type===name)?.count;
    const details=[...alarms.values()].filter(row=>row.title==='FuelLevel'&&row.detail.trim().toLowerCase()===kind).length;
    if(typeof declared==='number'&&declared>details) throw new Error('Incomplete fuel event details.');
  }
  return {alarms:[...alarms.values()].filter(row=>tripDay(row.timeMs)===day).sort((a,b)=>a.timeMs-b.timeMs)};
}
export function eventDayFresh(row:TripCoverage,now:number) {
  return now-row.savedAt.getTime() < (row.day===tripDay(now)?60_000:row.day===tripDay(now-tripDayMs)?300_000:tripDayMs);
}
export function createFuelEventService(client=createFleetxClient(),repository=fuelEventRepository,now=Date.now,
  pace=()=>new Promise<void>(resolve=>setTimeout(resolve,3000))) {
  const running=new Map<string,Promise<void>>(),failures=new Map<string,number>();
  let queue:Promise<unknown>=Promise.resolve();
  function syncDay(vehicle:TripVehicle,day:string) {
    const key=vehicle.id+':'+day,existing=running.get(key);
    if(existing)return existing;
    if((failures.get(key)??0)>now())return Promise.reject(new Error('Event refresh is cooling down.'));
    if(running.size>=40)return Promise.reject(new HttpError(429,'Fuel event preparation is busy.'));
    const job=queue.catch(()=>undefined).then(async()=>{
      const start=tripDayStart(day),range={from:day,to:day,start,end:start+tripDayMs-1};
      const prior=await repository.coverage(vehicle.id,range);
      if(prior[0]&&eventDayFresh(prior[0],now()))return;
      // Seed the new indexed day store from already downloaded, exact-day SQL
      // alarm sources before spending another Fleetx request on the same day.
      if(!prior[0]&&typeof repository.legacy==='function') {
        const old=await repository.legacy(vehicle,day);
        let normalized:FuelEventPayload|undefined;
        if(old)try{normalized=normalizeFuelEvents(old.payload,vehicle,day)}catch{/* Invalid legacy snapshots are not checkpoints. */}
        if(old&&normalized){await repository.save(vehicle.id,day,normalized,old.savedAt);failures.delete(key);return;}
      }
      await pace();
      const savedAt=new Date(now());
      const payload=await client.get('/api/v1/alarms/',{vehicleId:vehicle.id,from:range.start,to:range.end});
      await repository.save(vehicle.id,day,normalizeFuelEvents(payload,vehicle,day),savedAt);
      failures.delete(key);
    }).catch(error=>{failures.set(key,now()+60_000);if(failures.size>1000)failures.delete(failures.keys().next().value!);throw error;})
      .finally(()=>running.delete(key));
    running.set(key,job);queue=job;return job;
  }
  return {
    async read(input:Record<string,unknown>) {
      const range=tripRange(input,now()),value=input.vehicleNumber;
      if(typeof value!=='string'||!value.trim()||value.length>100)throw new HttpError(400,'Choose a fuel-event vehicle.');
      const matches=(await repository.vehicles()).filter(v=>[v.vehicleNumber,v.licensePlate].some(name=>name?.trim().toUpperCase()===value.trim().toUpperCase()));
      if(matches.length!==1)throw new HttpError(matches.length?409:404,'Fuel-event vehicle could not be matched uniquely.');
      const vehicle=matches[0];
      if(input.vehicleId!==undefined&&String(input.vehicleId)!==vehicle.id)throw new HttpError(400,'Fuel-event vehicle identifiers do not match.');
      const rows=await repository.read(vehicle.id,range),days=tripDays(range),saved=new Map(rows.map(row=>[row.day,row]));
      const missing=days.filter(day=>!saved.has(day));
      const stale=days.filter(day=>!saved.has(day)||!eventDayFresh(saved.get(day)!,now()));
      for(const day of [...missing,...stale.filter(day=>!missing.includes(day))])void syncDay(vehicle,day).catch(()=>undefined);
      const unique=new Map<string,FuelAlarm>();
      for(const row of rows)for(const alarm of row.payload.alarms)if(alarm.timeMs>=range.start&&alarm.timeMs<=range.end)unique.set(alarm.key,alarm);
      const alarms=[...unique.values()].filter(row=>row.title==='FuelLevel').sort((a,b)=>a.timeMs-b.timeMs);
      const pending=missing.length>0;
      return {alarms,fills:pending?null:alarms.filter(row=>row.detail.trim().toLowerCase()==='fill').length,
        thefts:pending?null:alarms.filter(row=>row.detail.trim().toLowerCase()==='theft').length,
        _storage:{source:'database',savedAt:rows.length?new Date(Math.min(...rows.map(row=>row.savedAt.getTime()))).toISOString():null,
          pending,stale:stale.length>0,coveredDays:days.length-missing.length,totalDays:days.length,...(pending?{retryAfter:5}:{})}};
    },
    async refreshRecent() {
      const range=rollingTripRange(now()),vehicles=await repository.vehicles();
      const coverage=new Map<string,TripCoverage[]>();
      for(const vehicle of vehicles)coverage.set(vehicle.id,await repository.coverage(vehicle.id,range));
      let failed=0;
      for(const day of tripDays(range).reverse())for(const vehicle of vehicles) {
        const prior=coverage.get(vehicle.id)!.find(row=>row.day===day);
        if(prior&&eventDayFresh(prior,now()))continue;
        try{await syncDay(vehicle,day)}catch{failed++}
      }
      if(failed)throw new Error('Some fuel-event days failed; progress resumes next minute.');
      return {vehicles:vehicles.length,from:range.from,to:range.to};
    },
    async drain(){while(running.size)await Promise.allSettled([...running.values()]);},
  };
}
export const fuelEventService=createFuelEventService();
