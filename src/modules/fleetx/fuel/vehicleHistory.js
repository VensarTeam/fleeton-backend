const { epochRange, fuelReportRange } = require('./fleetxFuelReports.js')
const {sensorConsumption,sensorTime} = require('./sensorFuelConsumption.js')

function istTimestamp(value) {
  if (/^\d{13}$/.test(value)) return Number(value)
  if (/^\d{10}$/.test(value)) return Number(value) * 1000
  if (typeof value !== 'string') return null
  const stamp = value.replace(' ', 'T')
  const time = Date.parse(/(Z|[+-]\d{2}:\d{2})$/.test(stamp) ? stamp : stamp + '+05:30')
  return Number.isFinite(time) ? time : null
}

function point(label, lat, lng) {
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || Math.abs(lat) > 90 || Math.abs(lng) > 180 || (lat === 0 && lng === 0)) return []
  return [{ label, lat, lng }]
}

async function vehicleHistory(kind, query, request) {
  const vehicleNumber = query.get('vehicleNumber')?.trim()
  const range = query.has('from') || query.has('to')
    ? epochRange(query.get('from'), query.get('to'))
    : fuelReportRange(query.get('date'), query.get('date'))
  if (!vehicleNumber || !range) return { status: 400, body: { error: 'Choose a vehicle and a valid date.' } }
  if (kind === 'timeline') {
    const rows = await request('/api/v1/tp/vehicles/raw-data', { params: { vehicleNumber, from: range.start, to: range.end } }, kind)
    if (!Array.isArray(rows)) throw new Error('Unexpected timeline response')
    const fixes = new Map()
    for (const row of rows) {
      if (row.vehicleNumber !== vehicleNumber || !point('GPS', row.latitude, row.longitude).length) continue
      const time = istTimestamp(row.timeStamp)
      if (time === null || time < range.start || time > range.end) continue
      const attrs = row.otherAttributes ?? {}
      const fuel = String(attrs.isFuelValid) === 'false' ? null :
        [attrs.fuel, attrs.FUEL_NORMALISED, attrs.FUEL_INSTANT]
          .map(value => /^\d+(?:\.\d+)?\s*L?$/i.test(String(value).trim()) ? parseFloat(value) : null)
          .find(value => Number.isFinite(value)) ?? null
      const ignition = String(attrs.ignition ?? row.status).toLowerCase()
      const counter = row.totalFuelConsumption ?? attrs.fuelConsumption
      const odo = row.totalOdometer ?? attrs.odometer
      const reading = value => /^\d+(?:\.\d+)?$/.test(value) && Number.isFinite(Number(value)) ? Number(value) : null
      const secondary = String(attrs.externalMachineStatus ?? row.externalMachineStatus).toLowerCase()
      fixes.set(time, {
        tripKm: reading(row.currentOdometer ?? attrs.tripOdometer),
        voltage: reading(attrs.power),
        secondary: ['true','1','on'].includes(secondary) ? true : ['false','0','off'].includes(secondary) ? false : null,

        odometer: /^\d+(?:\.\d+)?$/.test(odo) ? Number(odo) : null,
        consumption: /^\d+(?:\.\d+)?$/.test(counter) && Number.isFinite(Number(counter)) ? Number(counter) : null,
        address: typeof row.address==='string'?row.address:typeof row.location==='string'?row.location:null,
        time, lat: row.latitude, lng: row.longitude,
        speed: /^\d+(?:\.\d+)?$/.test(row.speed) ? Number(row.speed) : null,
        fuel: fuel === null ? null : Math.round(fuel * 100) / 100,
        ignition: ['true','1','ignition on'].includes(ignition) ? true :
          ['false','0','ignition off'].includes(ignition) ? false : null,
      })
    }
    return { status: 200, body: [...fixes.values()].sort((a,b) => a.time - b.time) }
  }
  const trips = kind === 'trips'
  const id = kind === 'fuel-events' && query.get('vehicleId')
  const filter = id && /^\d+$/.test(id) ? { vehicleId: id } : { vehicleNumber }
  const data = await request(trips ? '/api/v1/trips/byNumber' : '/api/v1/alarms/', {
    params: { ...filter, from: range.start, to: range.end },
  }, kind)
  const rows = trips ? data : data?.alarms
  if (!Array.isArray(rows)) throw new Error('Unexpected history response')
  const body = rows.filter(row => row && row.vehicleNumber === vehicleNumber).map(row => trips ? {
    title: row.sAddress || 'Trip start', detail: row.eAddress || 'Trip end',
    id: row.tripId, startMs: istTimestamp(row.sDate), endMs: istTimestamp(row.eDate), fuel: row.tFuel,
    time: row.sDate, end: row.eDate, distance: row.tOdo,
    points: [...point('Start', row.sLat, row.sLon), ...point('End', row.eLat, row.eLon)],
  } : {
    title: row.type || 'Vehicle alert', detail: row.subType || row.districtName || '',
    litres: row.type === 'FuelLevel' && /^-?\d+(?:\.\d+)?$/.test(row.currentValue)
      ? Math.abs(Number(row.currentValue)) : null,
    time: row.timeStamp, timeMs: istTimestamp(row.timeStamp), points: point('Alarm', row.latitude, row.longitude),
  }).sort((a, b) => String(b.time ?? '').localeCompare(String(a.time ?? '')))
  if(trips&&body.length) {
    const params={from:range.start,to:range.end,vehicleNumber}
    try {
      const [raw,alarms]=await Promise.all([
        request('/api/v1/tp/vehicles/raw-data',{params},'trip tank readings'),
        request('/api/v1/alarms/',{params},'trip fuel fills'),
      ])
      const balance=sensorConsumption(range,vehicleNumber,raw,alarms)
      const days=new Map(balance.days.map(day=>[day.date,day.litres]))
      for(const trip of body) {
        const start=Math.max(range.start,trip.startMs??range.start)
        const end=Math.min(range.end,trip.endMs??Date.now())
        const selectedAlarms={alarms:(alarms.alarms??[]).filter(row=>{const time=sensorTime(row.timeStamp);return time>=start&&time<=end})}
        trip.fuel=balance.total===null?null:sensorConsumption({start,end},vehicleNumber,raw,selectedAlarms).total
        trip.dailyFuel=trip.startMs?days.get(new Date(trip.startMs+19800000).toISOString().slice(0,10))??null:null
      }
    } catch {for(const trip of body){trip.fuel=null;trip.dailyFuel=null}}
  }
  if (kind === 'fuel-events') {
    const count = type => data.aggregations?.find(item => item.type === type)?.count ?? null
    return {status:200, body:{
      alarms:body.filter(row=>row.title==='FuelLevel'),
      fills:count('Fuel Fills'), thefts:count('Fuel Thefts'),
    }}
  }
  return { status: 200, body }
}

module.exports = { vehicleHistory }

