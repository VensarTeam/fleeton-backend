const {sensorConsumption, sensorBounds} = require('./sensorFuelConsumption.js')
const DAY = 86_400_000
const REPORT_OFFSET = 330 * 60_000
const datePattern = /^\d{4}-\d{2}-\d{2}$/
const pageSize = 200

function dateTime(date) {
  if (typeof date !== 'string' || !datePattern.test(date)) return NaN
  const time = Date.parse(`${date}T00:00:00Z`)
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === date ? time : NaN
}

function epochRange(from, to) {
  if (!/^\d{13}$/.test(from) || !/^\d{13}$/.test(to)) return null
  const start = Number(from)
  const end = Number(to)
  if (end < start) return null
  return { start, end, from: reportDay(start), to: reportDay(end) }
}

function fuelReportRange(from, to) {
  const range = epochRange(from, to)
  if (range) return dateTime(range.to) - dateTime(range.from) < 31 * DAY ? range : null
  const first = dateTime(from)
  const last = dateTime(to)
  if (!Number.isFinite(first) || !Number.isFinite(last) || last < first || last - first >= 31 * DAY) return null
  return { from, to, start: first - REPORT_OFFSET, end: last - REPORT_OFFSET + DAY - 1 }
}

function reportDay(value) {
  if (typeof value === 'string' && datePattern.test(value)) return value
  const timestamp = typeof value === 'number' || (typeof value === 'string' && /^\d+$/.test(value)) ? Number(value) : NaN
  const milliseconds = Number.isFinite(timestamp) ? (timestamp < 1e12 ? timestamp * 1000 : timestamp) : Date.parse(value)
  const date = new Date(milliseconds + REPORT_OFFSET)
  return Number.isFinite(date.getTime()) ? date.toISOString().slice(0, 10) : null
}

function fuelKind(value) {
  const name = (typeof value === 'string' ? value : value?.name)?.trim().toLowerCase()
  if (name === 'diesel') return 'diesel'
  if (name === 'petrol' || name === 'gasoline') return 'petrol'
  return null
}

function measure(value) {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (typeof value === 'string' && /^-?\d+(?:\.\d+)?$/.test(value.trim())) {
    const parsed = Number(value)
    return Number.isFinite(parsed) ? parsed : null
  }
  return null
}

async function readPages(request, path, params, source) {
  const rows = []
  for (let page = 0; ; page++) {
    const batch = await request(path, { params: { ...params, page, size: pageSize, sort: 'id,asc' } }, source)
    if (!Array.isArray(batch?.content) || !Number.isInteger(batch.totalPages) || typeof batch.last !== 'boolean') {
      throw new Error(`Unexpected Fleetx ${source} response.`)
    }
    if (Number.isInteger(batch.number) && batch.number !== page) throw new Error(`Unexpected Fleetx ${source} page.`)
    rows.push(...batch.content)
    if (batch.last || batch.totalPages === 0) return rows
    if (!batch.content.length || page + 1 >= batch.totalPages) throw new Error(`Incomplete Fleetx ${source} response.`)
  }
}

function aggregateFuelReport(range, usage, entries, vehicles) {
  const fuelById = new Map(vehicles.map((vehicle) => [String(vehicle.id), fuelKind(vehicle.fuelType ?? vehicle.vehicleModel?.fuelType)]))
  const days = new Map()
  let unclassified = 0

  function add(type, date, amount, vehicleId, metric) {
    if (!date || date < range.from || date > range.to || amount === null) return
    const kind = fuelKind(type) ?? (type == null ? fuelById.get(String(vehicleId)) : null)
    if (!kind) {
      if (amount !== 0) unclassified++
      return
    }
    const day = days.get(date) ?? {
      date, dieselLitres: null, petrolLitres: null, dieselSpend: null, petrolSpend: null,
    }
    const field = kind + metric
    day[field] = (day[field] ?? 0) + amount
    days.set(date, day)
  }

  for (const row of usage) {
    const volume = measure(row.totalFuelConsumption)
    if (volume !== null && volume < 0) continue
    add(row.fuelType, reportDay(row.date), volume, row.vehicleId, 'Litres')
  }

  const seenEntries = new Set()
  for (const row of entries) {
    const id = row.id == null ? undefined : String(row.id)
    if (id !== undefined && seenEntries.has(id)) continue
    if (id !== undefined) seenEntries.add(id)
    const currency = typeof row.currency === 'string' ? row.currency.trim().toUpperCase() : row.currency?.code
    if (currency && currency !== 'INR') continue
    add(row.fuelType ?? row.vehicle?.fuelType, reportDay(row.date), measure(row.totalAmount), row.vehicleId ?? row.vehicle?.id, 'Spend')
  }

  return { days: [...days.values()].sort((a, b) => a.date.localeCompare(b.date)), unclassified }
}

const dailyConsumptionCache = new WeakMap()
async function readDailyConsumption(range, request, suppliedVehicles) {
  let cache = dailyConsumptionCache.get(request)
  if (!cache) { cache = new Map(); dailyConsumptionCache.set(request, cache) }
  const vehicles=suppliedVehicles??await readPages(request,'/api/v2/vehicles/search',{
    allVehicles:'true',checkUserGroups:'true',showRemove:'true',showHealthPage:'false',
  },'vehicle listing')
  const usage = []
  async function readingsByDay(name) {
    const bounds = []
    for (let from = range.start; from <= range.end;) {
      const nextDay = Math.floor((from + REPORT_OFFSET) / DAY) * DAY - REPORT_OFFSET + DAY
      const to = Math.min(range.end, nextDay - 1)
      const raw = await request('/api/v1/tp/vehicles/raw-data', {params:{from,to,vehicleNumber:name}}, 'tank sensor readings')
      if (!Array.isArray(raw)) throw new Error('Invalid fuel sensor response.')
      bounds.push(...sensorBounds({start:from,end:to},name,raw))
      from = to + 1
    }
    return bounds
  }
  let next = 0
  async function worker() {
    while (next < vehicles.length) {
      const vehicle=vehicles[next++]
      const name=vehicle.licensePlate||vehicle.vehicleNumber
      if(!name)continue
      const key=JSON.stringify([vehicle.id,range.start,range.end])
      let entry = cache.get(key)
      if (!entry || entry.expires <= Date.now()) {
        const params={from:range.start,to:range.end}
        const promise = Promise.allSettled([
          readingsByDay(name),
          request('/api/v1/alarms/',{params:{...params,...(vehicle.id==null?{vehicleNumber:name}:{vehicleId:vehicle.id})}},'fuel fill events'),
        ]).then(results=>{
          const failure = results.find(result => result.status === 'rejected')
          if (failure) throw failure.reason
          const [raw, alarms] = results.map(result => result.value)
          if(!Array.isArray(raw)||!Array.isArray(alarms?.alarms))throw new Error('Invalid fuel sensor response.')
          const result=sensorConsumption(range,name,raw,alarms)
          return result.days.map(day=>({vehicleId:vehicle.id,...day,totalFuelConsumption:day.litres,
            fuelType:vehicle.fuelType??vehicle.vehicleModel?.fuelType}))
        }).catch(error => { cache.delete(key); throw error })
        entry = { promise, expires: Date.now() + 60000 }
        cache.set(key,entry)
        if (cache.size > 90) cache.delete(cache.keys().next().value)
      }
      usage.push(...await entry.promise)
    }
  }
  const results = await Promise.allSettled(Array.from({length:Math.min(3,vehicles.length)},worker))
  const failure = results.find(result => result.status === 'rejected')
  if (failure) throw failure.reason
  return usage
}

async function getSensorFuelTotals(range,request) {
  const usage=await readDailyConsumption(range,request)
  const totals=new Map()
  for(const row of usage) totals.set(String(row.vehicleId),(totals.get(String(row.vehicleId))??0)+row.totalFuelConsumption)
  return totals
}

async function getFuelConsumption(range, request) {
  const usage = await readDailyConsumption(range, request)
  let litres = null
  for (const row of usage) {
    const day = reportDay(row.date)
    const volume = measure(row.totalFuelConsumption)
    if (day && day >= range.from && day <= range.to && volume !== null && volume >= 0) {
      litres = (litres ?? 0) + volume
    }
  }
  return { litres }
}

async function getDailyFuelReport(range, request, byVehicle = false) {
  const params = { from: range.start, to: range.end }
  const [entries, vehicles] = await Promise.all([
    readPages(request, '/api/v1/fuel_entries/search', { ...params, vehicleDetails: 'true' }, 'fuel entries'),
    readPages(request, '/api/v2/vehicles/search', {
      allVehicles: 'true', checkUserGroups: 'true', showRemove: 'true', showHealthPage: 'false',
    }, 'vehicle listing'),
  ])
  const usage=await readDailyConsumption(range,request,vehicles)

  if (byVehicle) {
    const kinds = new Map(vehicles.map(v => [String(v.id), fuelKind(v.fuelType ?? v.vehicleModel?.fuelType)]))
    const labels = new Map(vehicles.map(v => [String(v.id), v.licensePlate || v.vehicleNumber]))
    const readings = []
    const purchases = []
    for (const row of usage) {
      const date = reportDay(row.date)
      const litres = measure(row.totalFuelConsumption)
      if (date >= range.from && date <= range.to && (litres === null || litres >= 0)) {
        readings.push({ fuelKind: fuelKind(row.fuelType) ?? kinds.get(String(row.vehicleId)), vehicle: labels.get(String(row.vehicleId)) || String(row.vehicleId), date, litres,
          openingLitres:row.openingLitres,closingLitres:row.closingLitres,filledLitres:row.filledLitres })
      }
    }
    const seen = new Set()
    for (const row of entries) {
      const date = reportDay(row.date)
      if (!date || date < range.from || date > range.to || (row.id != null && seen.has(row.id))) continue
      seen.add(row.id)
      const currency = (typeof row.currency === 'string' ? row.currency : row.currency?.code)?.toUpperCase()
      purchases.push({ fuelKind: fuelKind(row.fuelType ?? row.vehicle?.fuelType) ?? kinds.get(String(row.vehicleId ?? row.vehicle?.id)), vehicle: labels.get(String(row.vehicleId ?? row.vehicle?.id)) || row.vehicle?.licensePlate || 'Unassigned',
        date, litres: measure(row.quantity ?? row.litres ?? row.liters ?? row.volume), spend: !currency || currency === 'INR' ? measure(row.totalAmount) : null })
    }
    return { readings, purchases }
  }
  return aggregateFuelReport(range, usage, entries, vehicles)
}

// Keep the account-wide daily series separate from per-vehicle period totals.
async function getFuelAnalytics(range, request, vehiclesOnly = false, includeConsumption = true) {
  const params = { from: range.start, to: range.end }
  const [fleet, daily, sensor] = await Promise.allSettled([
    request('/api/v1/analytics/account/vehicle/', { params }, 'vehicle analytics'),
    vehiclesOnly ? null : request('/api/v1/analytics/day-wise-aggregation', { params: { ...params, isFuelVehicles: true } }, 'daily analytics'),
    includeConsumption ? readDailyConsumption(range,request) : null,
  ])
  const vehicleFuel=new Map(),dailyFuel=new Map()
  for(const row of sensor.value??[]) {
    vehicleFuel.set(String(row.vehicleId),(vehicleFuel.get(String(row.vehicleId))??0)+row.totalFuelConsumption)
    dailyFuel.set(row.date,(dailyFuel.get(row.date)??0)+row.totalFuelConsumption)
  }
  function metrics(row) {
    const idle = measure(row.idleDuration)
    return {
      speed: measure(row.speed),
      machineFuel: measure(row.totalFuelConsumptionConstructionMachinery),
      machineMs: measure(row.durationConstructionMachineryOn),
      engineMs: measure(row.durationEngineOn), consumed: null, distance: measure(row.totalOdometer), mileage: null,
      waste: measure(row.wastedFuel ?? row.wasteFuel),
      idle: idle == null ? null : idle / 60000,
    }
  }
  const vehicles = Array.isArray(fleet.value) ? fleet.value.filter(row => row.vehicleNumber).map(row => ({
    vehicle: row.vehicleNumber, id: row.vehicleId??row.id, ...metrics(row),
    consumed:vehicleFuel.get(String(row.vehicleId??row.id))??null,
    mileage:vehicleFuel.get(String(row.vehicleId??row.id))>0&&measure(row.totalOdometer)!==null?measure(row.totalOdometer)/vehicleFuel.get(String(row.vehicleId??row.id)):null,
  })) : null
  const days = Array.isArray(daily.value) ? daily.value
    .filter(row => row.date >= range.from && row.date <= range.to)
    .map(row => ({date:row.date, ...metrics(row),consumed:dailyFuel.get(row.date)??null}))
    .sort((a,b)=>a.date.localeCompare(b.date)) : null
  return { vehicles, days }
}

module.exports = { epochRange, fuelReportRange, aggregateFuelReport, getSensorFuelTotals, getFuelConsumption, getDailyFuelReport, getFuelAnalytics }

