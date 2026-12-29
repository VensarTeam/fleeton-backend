const cache=new Map()
function priceCity(address) {
  const parts=String(address??'').split(',').map(v=>v.trim()).filter(Boolean)
  const state=/^(telangana|andhra pradesh|maharashtra|karnataka|tamil nadu|kerala|gujarat|rajasthan|madhya pradesh|uttar pradesh|west bengal|odisha|bihar|punjab|haryana|assam|jharkhand|chhattisgarh|uttarakhand|himachal pradesh|goa|manipur|jammu.*kashmir|delhi)(?:\s*\d.*)?$/i
  const index=parts.findIndex(v=>state.test(v))
  const city=(index>0?parts[index-1]:parts.find(v=>/district/i.test(v)))?.replace(/\bdistrict\b|\d{6}/gi,'').trim()
  return city&&/^[a-zA-Z .-]{2,60}$/.test(city)?city.toLowerCase().replace(/[^a-z]+/g,'-').replace(/^-|-$/g,''):null
}
function parseDieselPrices(html) {
  const prices=new Map()
  // Today's price is separate from the historical table (which ends yesterday).
  const script=html.match(/<script\b[^>]*id=["']__NEXT_DATA__["'][^>]*>([\s\S]*?)<\/script>/i)
  if(script)try{
    const page=JSON.parse(script[1]).props?.pageProps
    for(const row of [...(page?.areaRes??[]),...(page?.currentDayData??[])]){
      const rate=Number(row.price)
      if(/^\d{4}-\d{2}-\d{2}$/.test(row.date)&&Number.isFinite(rate)&&rate>0&&rate<500)prices.set(row.date,rate)
    }
  }catch{ /* Fall back to the visible dated table. */ }
  for(const match of html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const text=match[1].replace(/<!--[\s\S]*?-->/g,'').replace(/<[^>]*>/g,' ').replace(/&nbsp;/g,' ')
    const row=text.match(/\b(\d{4}-\d{2}-\d{2})\b\s*(?:₹|&#8377;|&#x20b9;)\s*(\d+(?:\.\d+)?)/i)
    if(row&&Number(row[2])>0&&Number(row[2])<500)prices.set(row[1],Number(row[2]))
  }
  return prices
}
async function fuelPrice(date,location,fuel='diesel',fetcher=fetch) {
  if(!['diesel','petrol'].includes(fuel))return null
  const city=priceCity(location)
  if(!city||!/^\d{4}-\d{2}-\d{2}$/.test(date))return null
  const source='https://www.hindustantimes.com/fuel-prices/'+fuel+'-city-'+city
  const key=fuel+':'+city
  let entry=cache.get(key)
  if(!entry||entry.expires<Date.now()) {
    const promise=(async()=>{
      const response=await fetcher(source,{signal:AbortSignal.timeout(12000),headers:{Accept:'text/html'}})
      if(!response.ok)throw new Error('Price source unavailable')
      return parseDieselPrices(await response.text())
    })().catch(error=>{cache.delete(key);throw error})
    entry={promise,expires:Date.now()+21600000};cache.set(key,entry)
    if(cache.size>250)cache.delete(cache.keys().next().value)
  }
  const rate=(await entry.promise).get(date)
  return rate==null?null:{date,city:city.replaceAll('-',' '),rate,source}
}

const dieselPrice=(date,location,fetcher=fetch)=>fuelPrice(date,location,'diesel',fetcher)
module.exports = { priceCity, parseDieselPrices, dieselPrice, fuelPrice };
