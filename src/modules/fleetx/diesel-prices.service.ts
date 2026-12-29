import {HttpError} from '../../core/http-error';
import {createFleetxClient} from './fleetx.client';
import {fuelRepository} from './fuel.repository';
import {fuelKey} from './fuel.service';
type Price={date:string;city:string;rate:number;source:string};
const source=require('./fuel/dieselPrices.js') as {priceCity:(location:string)=>string|null;fuelPrice:(date:string,location:string,fuel?:'diesel'|'petrol')=>Promise<Price|null>};
type Query={fuel?:'diesel'|'petrol';id:string|number;date:string;location:string;point?:{lat:number;lng:number}};
const addressCache=new Map<string,{address:string;expires:number}>();
export function priceQueries(input:unknown):Query[]{
  const queries=(input as {queries?:unknown})?.queries;
  if(!Array.isArray(queries)||queries.length>100)throw new HttpError(400,'Provide up to 100 refueling dates and locations.');
  return queries.map(q=>{
    if(!q||!['number','string'].includes(typeof q.id)||String(q.id).length>80||typeof q.date!=='string'||!/^\d{4}-\d{2}-\d{2}$/.test(q.date)||!Number.isFinite(Date.parse(q.date))||new Date(q.date).toISOString().slice(0,10)!==q.date||typeof q.location!=='string'||q.location.length>1000)throw new HttpError(400,'Invalid refueling date or location.');
    if(q.point&&(!Number.isFinite(q.point.lat)||Math.abs(q.point.lat)>90||!Number.isFinite(q.point.lng)||Math.abs(q.point.lng)>180||(q.point.lat===0&&q.point.lng===0)))throw new HttpError(400,'Invalid refueling coordinates.');
    if(q.fuel!==undefined&&!['diesel','petrol'].includes(q.fuel))throw new HttpError(400,'Choose diesel or petrol.');
    return q;
  });
}
export function createDieselPricesService(client:Pick<ReturnType<typeof createFleetxClient>,'reverseAddresses'>=createFleetxClient(),repository:Pick<typeof fuelRepository,'read'|'save'>=fuelRepository,lookup=source.fuelPrice){
  return {async prices(input:unknown){
    const queries=priceQueries(input);
    const missing=new Map<string,{id:string;latitude:number;longitude:number}>();
    for(const q of queries)if(!source.priceCity(q.location)&&q.point){
      const key=JSON.stringify(q.point),cached=addressCache.get(key);
      if((!cached||cached.expires<Date.now())&&!missing.has(key))missing.set(key,{id:String(missing.size),latitude:q.point.lat,longitude:q.point.lng});
    }
    if(missing.size){
      const entries=[...missing];
      // A geocoding outage must not discard prices for fills with known districts.
      const result=await client.reverseAddresses(entries.map(([,point])=>point)).catch(()=>[]);
      if(Array.isArray(result))for(const row of result){const entry=entries.find(([,p])=>p.id===String(row.id));if(entry&&typeof row.address==='string'&&row.address.trim())addressCache.set(entry[0],{address:row.address,expires:Date.now()+86400000});}
      while(addressCache.size>5000)addressCache.delete(addressCache.keys().next().value!);
    }
    const prices:{id:string|number;price:Price|null}[]=[];
    const pendingPrices=new Map<string,Promise<Price|null>>();
    for(let i=0;i<queries.length;i+=3)prices.push(...await Promise.all(queries.slice(i,i+3).map(async q=>{
      const location=source.priceCity(q.location)?q.location:q.point?addressCache.get(JSON.stringify(q.point))?.address??q.location:q.location;
      const city=source.priceCity(location);
      if(!city)return {id:q.id,price:null};
      const fuel=q.fuel??'diesel';
      const path=fuel==='diesel'?'/diesel-prices':'/petrol-prices';
      const query={city,date:q.date},key=fuelKey(path,query);
      let pending=pendingPrices.get(key);
      if(!pending){
        pending=(async()=>{
          const saved=await repository.read('source',key).catch(()=>undefined);
          const cached=saved?.payload as Price|undefined;
          if(cached?.date===q.date&&cached.rate>0)return cached;
          const price=await lookup(q.date,location,fuel).catch(()=>null);
          if(price)await repository.save({kind:'source',key,path,query,payload:price}).catch(()=>{});
          return price;
        })();
        pendingPrices.set(key,pending);
      }
      return {id:q.id,price:await pending};
    })));
    return {prices};
  }};
}
export const dieselPricesService=createDieselPricesService();
