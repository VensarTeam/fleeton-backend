import { HttpError } from '../../core/http-error';
import { createFleetxClient } from './fleetx.client';
import { fuelRepository } from './fuel.repository';
import { tripRepository } from './trip.repository';
import { missingTripWindows, normalizeTrips, rollingTripRange, tripCoverageFresh, tripDay, tripDays, tripRange, type TripRange, type TripVehicle } from './trip.data';

export function createTripService(client = createFleetxClient(), repository = tripRepository, now = Date.now,
  liveSnapshot = () => fuelRepository.liveVehicles()) {
  const running = new Map<string, Promise<{ vehicleId: string; received: number; inserted: number; updated: number; windowsSynced: number }>>();
  const failures = new Map<string, { retryAt: number; message: string }>();
  let queue: Promise<unknown> = Promise.resolve();

  async function resolveVehicle(value: unknown) {
    if (typeof value !== 'string' || !value.trim() || value.length > 100 || /[\u0000-\u001f]/.test(value)) {
      throw new HttpError(400, 'Choose a valid Fleetx vehicle.');
    }
    const name = value.trim().toUpperCase();
    const matches = (await repository.vehicles()).filter(vehicle => [vehicle.vehicleNumber, vehicle.licensePlate]
      .some(alias => alias?.trim().toUpperCase() === name));
    if (matches.length !== 1) throw new HttpError(matches.length ? 409 : 404, 'The trip vehicle could not be matched uniquely.');
    return matches[0];
  }

  function syncVehicle(vehicle: TripVehicle, range: TripRange) {
    const existing = running.get(vehicle.id);
    if (existing) return existing;
    if (running.size >= 30) return Promise.reject(new HttpError(429, 'Trip backfill is busy. Retry shortly.'));
    const job = queue.catch(() => undefined).then(async () => {
      const coverage = await repository.coverage(vehicle.id, range);
      const windows = missingTripWindows(range, coverage, now());
      const result = { vehicleId: vehicle.id, received: 0, inserted: 0, updated: 0, windowsSynced: 0 };
      for (const window of windows) {
        const payload = await client.get('/api/v1/trips/byNumber', {
          vehicleNumber: vehicle.vehicleNumber, from: window.start, to: window.end,
        });
        const rows = normalizeTrips(payload, vehicle);
        const saved = await repository.save(vehicle, window, rows);
        if (!saved || !Number.isInteger(saved.received) || !Number.isInteger(saved.inserted) || !Number.isInteger(saved.updated)) {
          throw new HttpError(503, 'Trip save did not return a valid result. Check the trip SQL deployment.');
        }
        result.received += saved.received;
        result.inserted += saved.inserted;
        result.updated += saved.updated;
        result.windowsSynced++;
      }
      return result;
    }).finally(() => running.delete(vehicle.id));
    running.set(vehicle.id, job);
    queue = job;
    return job;
  }

  function prepare(vehicle: TripVehicle, range: TripRange) {
    const failure = failures.get(vehicle.id);
    if (failure && failure.retryAt > now()) return failure;
    if (!running.has(vehicle.id)) void syncVehicle(vehicle, range).then(() => failures.delete(vehicle.id)).catch(() => {
      failures.set(vehicle.id, { retryAt: now() + 30_000, message: 'Trip refresh is temporarily unavailable. Retrying automatically.' });
    });
    return undefined;
  }

  return {
    async vehicles() {
      const [vehicles, snapshot] = await Promise.all([repository.vehicles(), liveSnapshot().catch(() => [])]);
      return vehicles.map(vehicle => {
        const live = snapshot.find(value => value && typeof value === 'object' && String((value as Record<string, unknown>).vehicleId) === vehicle.id);
        return { ...(live as object | undefined), vehicleId: vehicle.id, vehicleNumber: vehicle.vehicleNumber,
          licensePlate: vehicle.licensePlate, vehicleName: vehicle.name, erpAsset: vehicle.erpAsset ?? null };
      });
    },
    async sync(input: Record<string, unknown>) {
      const range = input.from || input.to || input.date ? tripRange(input, now()) : rollingTripRange(now());
      const vehicle = await resolveVehicle(input.vehicleNumber);
      return syncVehicle(vehicle, range);
    },
    async refreshRecent() {
      const range = rollingTripRange(now());
      const vehicles = await repository.vehicles();
      let failed = 0;
      for (const vehicle of vehicles) {
        try { await syncVehicle(vehicle, range); }
        catch { failed++; }
      }
      if (failed) throw new Error('Some trip backfills failed; saved progress will resume next minute.');
      return { vehicles: vehicles.length, from: range.from, to: range.to };
    },
    async read(input: Record<string, unknown>) {
      const range = tripRange(input, now());
      const vehicle = await resolveVehicle(input.vehicleNumber);
      const [rows, coverage, fuel] = await Promise.all([
        repository.read(vehicle.id, range), repository.coverage(vehicle.id, range), repository.dailyFuel(vehicle, range),
      ]);
      const days = tripDays(range);
      const saved = new Map(coverage.map(entry => [entry.day, entry]));
      const coveredDays = days.filter(day => saved.has(day)).length;
      const pending = coveredDays < days.length;
      const stale = pending || coverage.some(entry => !tripCoverageFresh(entry, now()));
      const failure = stale ? prepare(vehicle, range) : undefined;
      const point = (lat: number | null, lng: number | null, label: string) => lat !== null && lng !== null && !(lat === 0 && lng === 0) ? [{ lat, lng, label }] : [];
      const trips = rows.map(row => ({
        id: row.sourceId || row.key, title: row.title || 'Trip start', detail: row.detail || (row.endMs === null ? 'Trip in progress' : 'Trip end'),
        startMs: row.startMs, endMs: row.endMs, distance: row.distance,
        // An upstream fuel counter is not a validated trip tank balance.
        fuel: null, dailyFuel: fuel.get(tripDay(row.startMs)) ?? null,
        points: [...point(row.startLat, row.startLng, 'Start'), ...point(row.endLat, row.endLng, 'End')],
      }));
      return { trips, _storage: {
        source: 'database', savedAt: coverage.length ? new Date(Math.max(...coverage.map(row => row.savedAt.getTime()))).toISOString() : null,
        pending, stale, coveredDays, totalDays: days.length,
        ...(pending ? { retryAfter: failure ? Math.max(1, Math.ceil((failure.retryAt - now()) / 1000)) : 3 } : {}),
        ...(failure ? { message: failure.message } : {}),
      } };
    },
    async drain() {
      while (running.size) await Promise.allSettled([...running.values()]);
    },
  };
}

export const tripService = createTripService();
