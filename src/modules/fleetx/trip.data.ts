import { createHash } from 'node:crypto';
import { HttpError } from '../../core/http-error';
import type { ErpReportAsset } from './erp-identity';

export const tripDayMs = 86_400_000;
const istOffset = 19_800_000;
export type TripVehicle = { id: string; vehicleNumber: string; licensePlate: string | null; name: string | null; erpAsset?: ErpReportAsset | null };
export type TripRange = { from: string; to: string; start: number; end: number };
export type TripCoverage = { day: string; savedAt: Date };
export type SavedTrip = {
  key: string; sourceId: string | null; vehicleNumber: string; startMs: number; endMs: number | null;
  distance: number | null; reportedFuel: number | null; title: string; detail: string;
  startLat: number | null; startLng: number | null; endLat: number | null; endLng: number | null;
  raw: Record<string, unknown>;
};
const rangeEngine = require('./fuel/fleetxFuelReports.js') as { fuelReportRange(from: string, to: string): TripRange | null };

export const tripDay = (time: number) => new Date(time + istOffset).toISOString().slice(0, 10);
export const tripDayStart = (day: string) => Date.parse(day + 'T00:00:00+05:30');
export function rollingTripRange(now: number): TripRange {
  const to = tripDay(now);
  const start = tripDayStart(to) - 29 * tripDayMs;
  return { from: tripDay(start), to, start, end: tripDayStart(to) + tripDayMs - 1 };
}
export function tripRange(input: Record<string, unknown>, now: number): TripRange {
  const range = rangeEngine.fuelReportRange(String(input.from ?? input.date ?? ''), String(input.to ?? input.date ?? ''));
  if (!range || range.to > tripDay(now)) throw new HttpError(400, 'Choose up to 31 trip days ending today or earlier.');
  return range;
}
export function tripDays(range: Pick<TripRange, 'from' | 'to'>) {
  const days: string[] = [];
  for (let time = tripDayStart(range.from); time <= tripDayStart(range.to); time += tripDayMs) days.push(tripDay(time));
  return days;
}
export function tripCoverageFresh(coverage: TripCoverage, now: number) {
  const yesterday = tripDay(now - tripDayMs);
  const ttl = coverage.day >= yesterday ? 60_000 : tripDayMs;
  return now - coverage.savedAt.getTime() < ttl;
}
/** Adjacent missing/stale days share one Fleetx request, up to the validated 31-day range. */
export function missingTripWindows(range: TripRange, coverage: TripCoverage[], now: number): TripRange[] {
  const saved = new Map(coverage.map(row => [row.day, row]));
  const windows: TripRange[] = [];
  for (const day of tripDays(range)) {
    const entry = saved.get(day);
    if (entry && tripCoverageFresh(entry, now)) continue;
    const start = tripDayStart(day), end = start + tripDayMs - 1;
    const previous = windows.at(-1);
    if (previous && previous.end + 1 === start) { previous.to = day; previous.end = end; }
    else windows.push({ from: day, to: day, start, end });
  }
  return windows;
}

function timestamp(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value < 1e12 ? value * 1000 : value;
  if (typeof value !== 'string' || !value.trim()) return null;
  if (/^\d{10,13}$/.test(value)) return timestamp(Number(value));
  const stamp = value.trim().replace(' ', 'T');
  const time = Date.parse(/(?:Z|[+-]\d{2}:?\d{2})$/.test(stamp) ? stamp : stamp + '+05:30');
  return Number.isFinite(time) ? time : null;
}
function number(value: unknown): number | null {
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  if (typeof value !== 'string' || !/^-?\d+(?:\.\d+)?$/.test(value.trim())) return null;
  return Number.isFinite(Number(value)) ? Number(value) : null;
}
function nonnegative(value: unknown) { const result = number(value); return result !== null && result >= 0 ? result : null; }
function coordinate(value: unknown, limit: number) { const result = number(value); return result !== null && Math.abs(result) <= limit ? result : null; }

export function normalizeTrips(payload: unknown, vehicle: TripVehicle): SavedTrip[] {
  if (!Array.isArray(payload)) throw new HttpError(502, 'Fleetx returned an unexpected trip format.');
  const trips = new Map<string, SavedTrip>();
  const names = new Set([vehicle.vehicleNumber, vehicle.licensePlate].filter(Boolean).map(name => name!.trim().toUpperCase()));
  for (const value of payload) {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new HttpError(502, 'Fleetx returned an invalid trip row.');
    const row = value as Record<string, unknown>;
    if (typeof row.vehicleNumber !== 'string' || !names.has(row.vehicleNumber.trim().toUpperCase())) continue;
    if (row.vehicleId != null && String(row.vehicleId) !== vehicle.id) throw new HttpError(502, 'Fleetx trip vehicle identity did not match.');
    const startMs = timestamp(row.sDate), endMs = timestamp(row.eDate);
    if (startMs === null || !Number.isSafeInteger(startMs) || (endMs !== null && (!Number.isSafeInteger(endMs) || endMs < startMs))) {
      throw new HttpError(502, 'Fleetx returned invalid trip times.');
    }
    if (typeof row.tripId === 'number' && !Number.isSafeInteger(row.tripId)) throw new HttpError(502, 'Fleetx trip identifier is not safely represented.');
    const sourceId = typeof row.tripId === 'string' ? row.tripId.trim() || null : typeof row.tripId === 'number' ? String(row.tripId) : null;
    if (sourceId && sourceId.length > 512) throw new HttpError(502, 'Fleetx trip identifier is too long.');
    const key = createHash('sha256').update(sourceId ? `trip:${sourceId}` : `start:${startMs}`).digest('hex');
    const item: SavedTrip = {
      key, sourceId, vehicleNumber: vehicle.vehicleNumber, startMs, endMs,
      distance: nonnegative(row.tOdo), reportedFuel: nonnegative(row.tFuel),
      title: typeof row.sAddress === 'string' ? row.sAddress.slice(0, 2000) : '',
      detail: typeof row.eAddress === 'string' ? row.eAddress.slice(0, 2000) : '',
      startLat: coordinate(row.sLat, 90), startLng: coordinate(row.sLon, 180),
      endLat: coordinate(row.eLat, 90), endLng: coordinate(row.eLon, 180), raw: row,
    };
    const prior = trips.get(key);
    if (!prior || item.endMs !== null || prior.endMs === null) trips.set(key, item);
  }
  return [...trips.values()];
}
