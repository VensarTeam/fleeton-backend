import { createHash } from 'node:crypto';
import { HttpError } from '../../core/http-error';
import { createFleetxClient } from './fleetx.client';
import { fuelRepository, type FuelSnapshot } from './fuel.repository';
import { automaticFuelQueries, fuelReportTtl } from './fuel.presets';

type Params = Record<string, string | number | boolean>;
type Range = { from: string; to: string; start: number; end: number };
type SourceRequest = (path: string, options: { params: Params }, source?: string) => Promise<unknown>;
type Engine = {
  aggregateFuelReport(range: Range, usage: Record<string, unknown>[], entries: Record<string, unknown>[], vehicles: unknown[]): unknown;
  fuelReportRange(from: string, to: string): Range | null;
  getDailyFuelReport(range: Range, request: SourceRequest, byVehicle?: boolean): Promise<unknown>;
  getFuelAnalytics(range: Range, request: SourceRequest, vehiclesOnly?: boolean, consumption?: boolean): Promise<{ vehicles: { vehicle: string }[] | null; days: unknown[] | null }>;
  getFuelConsumption(range: Range, request: SourceRequest): Promise<unknown>;
};
const engine: Engine = require('./fuel/fleetxFuelReports.js');
const { odometerBounds, getDailyOdometerReport } = require('./fuel/dailyOdometer.js') as {
  odometerBounds(range: {start:number;end:number},vehicle:string,rows:unknown[]):unknown[];
  getDailyOdometerReport(range:Range,vehicle:string,request:SourceRequest,onDay?:(day:{vehicle:string;date:string;odometer:number|null;time:number|null})=>void):Promise<unknown>;
};
const { sensorBounds } = require('./fuel/sensorFuelConsumption.js') as {
  sensorBounds(range: { start: number; end: number }, vehicle: string, rows: unknown[]): unknown[];
};
const { getEngineHours } = require('./fuel/engineHours.js') as {
  getEngineHours(range: Range, vehicle: string, request: SourceRequest): Promise<unknown>;
};
const { vehicleHistory } = require('./fuel/vehicleHistory.js') as {
  vehicleHistory(kind: string, query: URLSearchParams, request: SourceRequest): Promise<{ status: number; body: unknown }>;
};

export function fuelKey(path: string, query: Record<string, unknown>) {
  return createHash('sha256').update(JSON.stringify([path, Object.entries(query).sort(([a], [b]) => a.localeCompare(b))])).digest('hex');
}

export function fuelQuery(input: Record<string, unknown>) {
  const range = engine.fuelReportRange(String(input.from ?? ''), String(input.to ?? ''));
  if (!range) throw new HttpError(400, 'Select a valid fuel date range of up to 31 days.');
  const view = String(input.view || 'summary');
  if (!['summary', 'vehicles', 'analytics', 'consumption', 'utilization', 'vehicle-day', 'odometer', 'engine-hours'].includes(view)) {
    throw new HttpError(400, 'Unsupported fuel report view.');
  }
  const query: Record<string, string> = { from: String(range.start), to: String(range.end), view };
  if(['vehicles','summary','consumption'].includes(view))query.calculation='daily-fuel-balance-v2';
  if (view === 'analytics') {
    query.vehiclesOnly = input.vehiclesOnly === '1' ? '1' : '0';
    query.consumption = input.consumption === '0' ? '0' : '1';
  }
  if (view === 'vehicle-day' || view === 'odometer' || view === 'engine-hours') {
    if (typeof input.vehicleNumber !== 'string' || !input.vehicleNumber.trim() || input.vehicleNumber.length > 100) {
      throw new HttpError(400, 'Choose a vehicle for the daily report.');
    }
    query.vehicleNumber = input.vehicleNumber.trim();
    if (view === 'odometer') query.projection = 'daily-odometer-v2';
  }
  return { query, range, key: fuelKey('/fuel-report', query) };
}

export function createFuelService(client = createFleetxClient(), repository = fuelRepository, now = Date.now) {
  const running = new Map<string, Promise<FuelSnapshot>>();
  const failures = new Map<string, { retryAt: number; message: string }>();
  // Bound account-wide upstream traffic; identical views share a promise.
  let queue: Promise<unknown> = Promise.resolve();
  let distanceQueue: Promise<unknown> = Promise.resolve();
  let odometerQueue: Promise<unknown> = Promise.resolve();
  const odometerProgress = new Map<string, {vehicle:string;date:string;odometer:number|null;time:number|null}[]>();
  let historyQueue: Promise<unknown> = Promise.resolve();
  let sourceQueue: Promise<unknown> = Promise.resolve();
  const ttl = (end: number) => end >= now() - 86_400_000 ? 60_000 : 86_400_000;
  const fresh = (row: FuelSnapshot | undefined, end: number) => !!row && now() - row.savedAt.getTime() < ttl(end);
  const freshReport = (row: FuelSnapshot | undefined, range: Range) => !!row && now() - row.savedAt.getTime() < fuelReportTtl(range.start, range.end, now());
  function sourceRequest(profile: 'fuel' | 'history' | 'odometer' = 'fuel', onSource?: (savedAt: Date, fallback: boolean) => void): SourceRequest {
    return (path, { params }) => {
      const job = sourceQueue.catch(() => undefined).then(async () => {
        const compact = profile !== 'history' && path === '/api/v1/tp/vehicles/raw-data';
        const project = profile === 'odometer' ? odometerBounds : sensorBounds;
        const storedQuery = compact ? { ...params, projection: profile === 'odometer' ? 'daily-odometer-v2' : 'daily-fuel-bounds-v1' } : params;
        const key = fuelKey(path, storedQuery);
        let stored = await repository.read('source', key);
        const end = typeof params.to === 'number' ? params.to : now();
        const use = (snapshot: FuelSnapshot, fallback = false) => { onSource?.(snapshot.savedAt, fallback); return snapshot.payload; };
        // Reuse already downloaded daily history when introducing compact storage.
        if (!stored && compact) {
          const legacy = await repository.read('source', fuelKey(path, params));
          if (legacy && Array.isArray(legacy.payload)) {
            await repository.save({ kind: 'source', key, path, query: storedQuery,
              start: Number(params.from), end: Number(params.to), savedAt: legacy.savedAt,
              payload: project({ start: Number(params.from), end: Number(params.to) }, String(params.vehicleNumber), legacy.payload) });
            stored = await repository.read('source', key);
          }
        }
        if (fresh(stored, end)) return use(stored!);
        let upstream: unknown;
        try { upstream = await client.get(path, params); }
        catch (error) {
          if (stored) return use(stored, true);
          throw error;
        }
        if (compact && !Array.isArray(upstream)) throw new HttpError(502, 'Invalid fuel sensor response.');
        const payload = compact ? project({ start: Number(params.from), end: Number(params.to) }, String(params.vehicleNumber), upstream as unknown[]) : upstream;
        await repository.save({ kind: 'source', key, path, query: storedQuery, payload,
          start: typeof params.from === 'number' ? params.from : undefined, end: typeof params.to === 'number' ? params.to : undefined });
        const saved = await repository.read('source', key);
        if (!saved) throw new Error('Fuel source was not persisted.');
        return use(saved);
      });
      sourceQueue = job;
      return job;
    };
  }

  async function sync(input: Record<string, unknown>): Promise<FuelSnapshot> {
    const { query, range, key } = fuelQuery(input);
    const existing = running.get(key);
    if (existing) return existing;
    if (running.size >= 40) throw new HttpError(429, 'Too many fuel reports are being prepared. Retry shortly.');
    // Keep distance charts moving while fuel reports download sensor history.
    // sourceRequest still serializes upstream calls and retains account pacing.
    const distanceOnly = query.view === 'analytics' && query.consumption === '0';
    const job = (distanceOnly ? distanceQueue : query.view === 'odometer' ? odometerQueue : queue).catch(() => undefined).then(async () => {
      const current = await repository.read('report', key);
      if (freshReport(current, range)) return current!;
      if (query.view === 'summary' || query.view === 'consumption') {
        const basis = await repository.read('report', fuelQuery({ ...query, view: 'vehicles' }).key);
        const data = basis?.payload as {
          readings?: { date: string; fuelKind?: string | null; litres: number | null }[];
          purchases?: { date: string; fuelKind?: string | null; spend?: number | null }[];
        } | undefined;
        if (basis && Array.isArray(data?.readings) && Array.isArray(data.purchases)) {
          let litres: number | null = null;
          for (const row of data.readings) if (typeof row.litres === 'number' && Number.isFinite(row.litres) && row.litres >= 0) litres = (litres ?? 0) + row.litres;
          const payload = query.view === 'consumption' ? { litres } : engine.aggregateFuelReport(range,
            data.readings.map(row => ({ date: row.date, fuelType: row.fuelKind, totalFuelConsumption: row.litres })),
            data.purchases.map((row, id) => ({ id, date: row.date, fuelType: row.fuelKind, totalAmount: row.spend })), []);
          if (current && basis.savedAt <= current.savedAt && JSON.stringify(current.payload) === JSON.stringify(payload)) return current;
          await repository.save({ kind: 'report', key, path: '/fuel-report', query,
            start: range.start, end: range.end, payload, savedAt: basis.savedAt });
          const saved = await repository.read('report', key);
          if (!saved) throw new HttpError(503, 'Derived fuel report could not be read after saving.');
          return saved;
        }
      }
      let failed = false;
      let sourceTime = now();
      const storedRequest = sourceRequest(query.view === 'odometer' ? 'odometer' : query.view === 'engine-hours' ? 'history' : 'fuel', (savedAt, fallback) => { if (fallback) sourceTime = Math.min(sourceTime, savedAt.getTime()); });
      const request: SourceRequest = async (path, options) => {
        try {
          return await storedRequest(path, options);
        } catch (error) { failed = true; throw error; }
      };
      let payload: unknown;
      if (query.view === 'engine-hours') {
        payload = await getEngineHours(range, query.vehicleNumber, request);
      } else if (query.view === 'odometer') {
        payload = await getDailyOdometerReport(range,query.vehicleNumber,request,day=>{
          const days=odometerProgress.get(key)??[];
          odometerProgress.set(key,[...days.filter(row=>row.date!==day.date),day].sort((a,b)=>a.date.localeCompare(b.date)));
          if(odometerProgress.size>100)odometerProgress.delete(odometerProgress.keys().next().value!);
        });
      } else if (query.view === 'analytics' || query.view === 'vehicle-day') {
        const analytics = await engine.getFuelAnalytics(range, request, query.view === 'vehicle-day' || query.vehiclesOnly === '1', query.consumption !== '0');
        if (!analytics.vehicles || (query.view === 'analytics' && query.vehiclesOnly !== '1' && !analytics.days)) {
          throw new HttpError(502, 'Fleetx returned incomplete fuel analytics.');
        }
        payload = query.view === 'vehicle-day' ? { metrics: analytics.vehicles.find(row => row.vehicle === query.vehicleNumber) ?? null } : analytics;
      } else if (query.view === 'utilization') {
        const params = { from: range.start, to: range.end };
        const [daily, groups] = await Promise.all([
          request('/api/v1/overview/utilization/daily', { params }),
          request('/api/v1/overview/vehicle-utilization', { params }),
        ]);
        if (!Array.isArray(daily) || !Array.isArray(groups)) throw new HttpError(502, 'Fleetx returned incomplete utilization data.');
        payload = { days: daily.map(row => ({ date: row.startDate?.slice(0, 10),
          used: Array.isArray(row.utilizedVehicleLicensePlates) ? row.utilizedVehicleLicensePlates : [],
          unused: Array.isArray(row.unutilizedVehicleLicensePlates) ? row.unutilizedVehicleLicensePlates : [] })), groups };
      } else if (query.view === 'consumption') payload = await engine.getFuelConsumption(range, request);
      else payload = await engine.getDailyFuelReport(range, request, query.view === 'vehicles');
      // The legacy analytics engine tolerates upstream failures for live rendering.
      // A persisted report must be complete; failed refreshes must not replace good data.
      if (failed) throw new HttpError(502, 'Fuel data could not be refreshed completely.');
      if (current && sourceTime <= current.savedAt.getTime() && JSON.stringify(payload) === JSON.stringify(current.payload)) return current;
      await repository.save({ kind: 'report', key, path: '/fuel-report', query, start: range.start, end: range.end, payload, savedAt: new Date(sourceTime) });
      const saved = await repository.read('report', key);
      if (!saved) throw new HttpError(503, 'Fuel report could not be read after saving.');
      return saved;
    }).finally(() => running.delete(key));
    running.set(key, job);
    if(distanceOnly) distanceQueue = job;
    else if(query.view === 'odometer') odometerQueue = job;
    else queue = job;
    return job;
  }

  function prepare(input: Record<string, unknown>) {
    const { key } = fuelQuery(input);
    const failure = failures.get(key);
    if (failure && failure.retryAt > now()) return failure;
    if (!running.has(key)) {
      void sync(input).then(() => { failures.delete(key); odometerProgress.delete(key); }).catch((error: unknown) => {
        const upstreamRetryAt = client.cooldownUntil?.() ?? 0;
        const detail = error instanceof HttpError ? error.message : 'Fuel data is temporarily unavailable.';
        failures.set(key, {
          retryAt: upstreamRetryAt > now() ? upstreamRetryAt : now() + 30_000,
          message: detail + ' Retrying automatically.',
        });
        if (failures.size > 100) failures.delete(failures.keys().next().value!);
      });
    }
    return undefined;
  }

  function pendingPayload(view: string): object {
    if (view === 'odometer') return { days: null };
    if (view === 'engine-hours') return { vehicle: null, totalEngineMs: null, recordedAt: null, source: 'totalWorkingHoursEM' };
    if (view === 'vehicles') return { readings: [], purchases: [] };
    if (view === 'analytics') return { vehicles: null, days: null };
    if (view === 'consumption') return { litres: null };
    if (view === 'utilization') return { days: null, groups: null };
    if (view === 'vehicle-day') return { metrics: null };
    return { days: [], unclassified: 0 };
  }

  return {
    sync,
    async drain() {
      while (running.size) await Promise.allSettled([...running.values()]);
      await sourceQueue.catch(() => undefined);
    },
    async history(kind: string, input: Record<string, unknown>) {
      if (!['fuel-events', 'trips', 'alerts', 'timeline'].includes(kind)) throw new HttpError(400, 'Unsupported history view.');
      const queryInput = { ...input, from: input.from ?? input.date, to: input.to ?? input.date, view: 'vehicle-day' };
      const { range, query } = fuelQuery(queryInput);
      if (input.vehicleId !== undefined && (typeof input.vehicleId !== 'string' || !/^\d{1,20}$/.test(input.vehicleId))) {
        throw new HttpError(400, 'Invalid Fleetx vehicle identifier.');
      }
      if (typeof input.vehicleId === 'string') query.vehicleId = input.vehicleId;
      const path = '/history/' + kind;
      const key = fuelKey(path, query);
      const saved = await repository.read('report', key);
      if (fresh(saved, range.end)) return saved!;
      const existing = running.get(key);
      if (existing) return existing;
      if (running.size >= 40) throw new HttpError(429, 'Too many fuel reports are being prepared.');
      const job = historyQueue.catch(() => undefined).then(async () => {
        try {
          let sourceTime = now();
          const result = await vehicleHistory(kind, new URLSearchParams(query), sourceRequest('history', (savedAt, fallback) => {
            if (fallback) sourceTime = Math.min(sourceTime, savedAt.getTime());
          }));
          if (result.status !== 200) throw new HttpError(result.status, 'Invalid vehicle history request.');
          await repository.save({ kind: 'report', key, path, query, start: range.start, end: range.end, payload: result.body, savedAt: new Date(sourceTime) });
          const stored = await repository.read('report', key);
          if (!stored) throw new Error('Vehicle history was not persisted.');
          return stored;
        } catch (error) {
          if (saved) return saved;
          if (error instanceof HttpError) throw error;
          throw new HttpError(502, 'Saved vehicle history is unavailable. Retry shortly.');
        }
      }).finally(() => running.delete(key));
      running.set(key, job);
      historyQueue = job;
      return job;
    },
    async read(input: Record<string, unknown>) {
      const { key, range, query } = fuelQuery(input);
      let saved = await repository.read('report', key);
      if (freshReport(saved, range)) return { ...saved!, stale: false };
      // The total is the sum of the already persisted per-vehicle balances.
      // Keep its source timestamp when deriving it during an upstream outage.
      if (query.view === 'consumption') {
        const vehicles = await repository.read('report', fuelQuery({ ...query, view: 'vehicles' }).key);
        const readings = (vehicles?.payload as { readings?: { litres: number | null }[] } | undefined)?.readings;
        if (vehicles && Array.isArray(readings) && (!saved || vehicles.savedAt > saved.savedAt)) {
          let litres: number | null = null;
          for (const row of readings) if (typeof row.litres === 'number' && Number.isFinite(row.litres) && row.litres >= 0) litres = (litres ?? 0) + row.litres;
          await repository.save({ kind: 'report', key, path: '/fuel-report', query,
            start: range.start, end: range.end, payload: { litres }, savedAt: vehicles.savedAt });
          saved = await repository.read('report', key);
        }
      }
      if (saved) {
        const stale = !freshReport(saved, range);
        if (stale) prepare(input);
        return { ...saved, stale };
      }
      // A page read must never wait behind upstream history downloads.
      const failure = prepare(input);
      const days=query.view==='odometer'?odometerProgress.get(key)??[]:undefined;
      return { payload: days?{days}:pendingPayload(query.view), savedAt: null, stale: true, pending: true,
        ...(days?{coveredDays:days.length,totalDays:1+Math.round((Date.parse(range.to)-Date.parse(range.from))/86400000)}:{}),
        message: failure?.message, retryAfter: failure ? Math.max(1, Math.ceil((failure.retryAt - now()) / 1000)) : 3 };
    },
    async refreshRecent() {
      // A 429 applies to the whole Fleetx account. Let that window expire before
      // walking the automatic report list and queuing a burst of doomed refreshes.
      if ((client.cooldownUntil?.() ?? 0) > now()) return;
      const queries = [
        ...automaticFuelQueries(now()),
      ];
      const seen = new Set<string>();
      let failed = 0;
      for (const query of queries) {
        const { key } = fuelQuery(query);
        if (seen.has(key)) continue;
        seen.add(key);
        try { await sync(query); }
        catch { failed++; }
      }
      // A failed old range must not prevent other presets from being saved.
      if (failed) throw new Error('Some automatic fuel ranges could not be refreshed; retry on the next tick.');
    },
  };
}

export const fuelService = createFuelService();
