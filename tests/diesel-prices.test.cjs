const {test}=require('node:test');
const assert=require('node:assert/strict');
const {createDieselPricesService,priceQueries}=require('../src/modules/fleetx/diesel-prices.service');
const source=require('../src/modules/fleetx/fuel/dieselPrices.js');
test('price queries validate dates and coordinates without accepting arbitrary source URLs',()=>{
 for(const q of [{date:'2026-02-30',location:'Khammam, Telangana'},{date:'2026-12-29',location:'',point:{lat:100,lng:80}},{date:'2026-12-29',location:'',point:{lat:0,lng:0}}])assert.throws(()=>priceQueries({queries:[{id:1,...q}]}));
 assert.equal(priceQueries({queries:[{id:1,date:'2026-12-29',location:'Khammam, Telangana'}]}).length,1);
});
test('fill coordinates resolve on the backend and date-specific district prices persist for later requests',async()=>{
 const stored=new Map();let locations=0,lookups=0;
 const repo={read:async(kind,key)=>stored.get(key),save:async row=>stored.set(row.key,{payload:row.payload,savedAt:new Date()})};
 const client={reverseAddresses:async coordinates=>{locations++;assert.equal(coordinates.length,1);return coordinates.map(p=>({id:p.id,address:'MAIN ROAD, Khammam, Telangana, India'}))}};
 const lookup=async(date,location)=>{lookups++;assert.match(location,/Khammam/);return {date,city:'khammam',rate:103.82,source:'https://www.hindustantimes.com/fuel-prices/diesel-city-khammam'}};
 const service=createDieselPricesService(client,repo,lookup);
 const queries=[{id:0,date:'2026-12-29',location:'',point:{lat:17.4567,lng:80.1234}},{id:1,date:'2026-12-29',location:'',point:{lat:17.4567,lng:80.1234}}];
 const first=await service.prices({queries});assert.equal(first.prices[0].price.rate,103.82);assert.equal(first.prices[1].price.rate,103.82);assert.equal(locations,1);assert.ok(stored.size>0);
 const count=lookups;await service.prices({queries});assert.equal(lookups,count);
});
test('unpublished historical rates remain unavailable and are not persisted as zero',async()=>{
 let saved=0;
 const service=createDieselPricesService({reverseAddresses:async()=>[]},{read:async()=>undefined,save:async()=>{saved++}},async()=>null);
 assert.equal((await service.prices({queries:[{id:1,date:'2000-01-01',location:'Khammam, Telangana'}]})).prices[0].price,null);
 assert.equal(saved,0);
});
test('current and historical dates are parsed from the production price source format',()=>{
 const html='<script id="__NEXT_DATA__">'+JSON.stringify({props:{pageProps:{currentDayData:[{date:'2026-12-29',price:'103.82'}],areaRes:[{date:'2026-12-28',price:'103.82'}]}}})+'</script>';
 assert.equal(source.parseDieselPrices(html).get('2026-12-29'),103.82);
 assert.equal(source.parseDieselPrices(html).get('2026-12-28'),103.82);
});
