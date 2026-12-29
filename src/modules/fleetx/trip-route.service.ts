import { HttpError } from '../../core/http-error';
import { createFleetxClient } from './fleetx.client';
import { rollingTripRange, tripDay, tripDays, tripDayStart, tripDayMs, tripRange, type TripRange, type TripVehicle, type TripCoverage } from './trip.data';
import { tripRouteRepository, type RoutePoint } from './trip-route.repository';

const { vehicleHistory } = require('./fuel/vehicleHistory.js');
export function routeDayFresh(row: TripCoverage, now: number) {
  const age = now - row.savedAt.getTime();
  return age < (row.day === tripDay(now) ? 60_000 : row.day === tripDay(now - tripDayMs) ? 300_000 : tripDayMs);
}

export function createTripRouteService(client = createFleetxClient(), repository = tripRouteRepository, now = Date.now) {
  const running = new Map<string, Promise<void>>();
  const failures = new Map<string, number>();
  let queue: Promise<unknown> = Promise.resolve();
  function syncDay(vehicle: TripVehicle, day: string) {
    const key = vehicle.id + ':' + day;
    const existing = running.get(key);
    if (existing) return existing;
    if ((failures.get(key) ?? 0) > now()) return Promise.reject(new HttpError(503, 'GPS route refresh is retrying shortly.'));
    if (running.size >= 40) return Promise.reject(new HttpError(429, 'GPS route sync is busy. Retry shortly.'));
    const job = queue.catch(() => undefined).then(async () => {
      const start = tripDayStart(day), end = start + tripDayMs - 1;
      const range = { from: day, to: day, start, end };
      const prior = await repository.coverage(vehicle.id, range);
      if (prior[0] && routeDayFresh(prior[0], now())) return;
      const startedAt = new Date(now());
      const response = await vehicleHistory('timeline', new URLSearchParams({ vehicleNumber: vehicle.vehicleNumber,
        from: String(start), to: String(end) }), async (path: string, options: { params: Record<string, string | number> }) => {
        const payload = await client.get(path, options.params);
        if (!Array.isArray(payload) || payload.some(row => !row || typeof row !== 'object' ||
          (row.vehicleNumber === vehicle.vehicleNumber && row.vehicleId != null && String(row.vehicleId) !== vehicle.id))) {
          throw new HttpError(502, 'Fleetx returned invalid GPS route data.');
        }
        return payload;
      });
      if (response.status !== 200 || !Array.isArray(response.body)) throw new HttpError(502, 'Fleetx route could not be normalized.');
      await repository.save(vehicle.id, day, response.body, startedAt);
      failures.delete(key);
    }).catch(error => {
      failures.set(key, now() + 60_000);
      if (failures.size > 1000) failures.delete(failures.keys().next().value!);
      throw error;
    }).finally(() => running.delete(key));
    running.set(key, job); queue = job;
    return job;
  }
  async function resolveVehicle(value: unknown) {
    if (typeof value !== 'string' || !value.trim() || value.length > 100) throw new HttpError(400, 'Choose a GPS vehicle.');
    const name = value.trim().toUpperCase();
    const matches = (await repository.vehicles()).filter(v => [v.vehicleNumber, v.licensePlate].some(alias => alias?.trim().toUpperCase() === name));
    if (matches.length !== 1) throw new HttpError(matches.length ? 409 : 404, 'The GPS vehicle could not be matched uniquely.');
    return matches[0];
  }
  function prepare(vehicle: TripVehicle, days: string[]) {
    for (const day of days) void syncDay(vehicle, day).catch(() => undefined);
  }
  return {
    async read(input: Record<string, unknown>, compressed=false) {
      const range = tripRange(input, now());
      const vehicle = await resolveVehicle(input.vehicleNumber);
      // One indexed SQL read; never await a Fleetx request on the playback path.
      const saved = await (compressed && typeof repository.readCompressed==='function'
        ? repository.readCompressed(vehicle.id,range) : repository.read(vehicle.id, range));
      const days = tripDays(range), byDay = new Map(saved.map(row => [row.day, row]));
      const missing = days.filter(day => !byDay.has(day));
      const stale = days.filter(day => !byDay.has(day) || !routeDayFresh(byDay.get(day)!, now()));
      prepare(vehicle, [...missing, ...stale.filter(day => !missing.includes(day))]);
      const points = new Map<number, RoutePoint>();
      for (const row of saved) for (const point of row.points) if (point.time >= range.start && point.time <= range.end) points.set(point.time, point);
      return { points: [...points.values()].sort((a,b) => a.time-b.time), _storage: {
        source: 'database', savedAt: saved.length ? new Date(Math.min(...saved.map(row => row.savedAt.getTime()))).toISOString() : null,
        pending: missing.length > 0, stale: stale.length > 0, coveredDays: days.length-missing.length, totalDays: days.length,
        ...(missing.length ? { retryAfter: 5 } : {}),
      } };
    },
    async refreshRecent() {
      const range: TripRange = rollingTripRange(now());
      const vehicles = await repository.vehicles();
      const saved = new Map<string, TripCoverage[]>();
      for (const vehicle of vehicles) saved.set(vehicle.id, await repository.coverage(vehicle.id, range));
      let failed = 0;
      // Newest first, round-robin across vehicles. Successful empty days also checkpoint.
      for (const day of tripDays(range).reverse()) for (const vehicle of vehicles) {
        const prior = saved.get(vehicle.id)!.find(row => row.day === day);
        if (prior && routeDayFresh(prior, now())) continue;
        try { await syncDay(vehicle, day); } catch { failed++; }
      }
      if (failed) throw new Error('Some GPS days could not be synced; saved progress resumes next minute.');
      return { vehicles: vehicles.length, from: range.from, to: range.to };
    },
    async drain() { while (running.size) await Promise.allSettled([...running.values()]); },
  };
}
export const tripRouteService = createTripRouteService();
