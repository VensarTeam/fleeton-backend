# Trip Management database sync

Deploy `fleetx-trips.sql` after the existing Fleetx live/fuel migrations. It is
safe to rerun. No new credentials are needed; the trip service uses backend
`FLEETX_*` credentials and the existing SQL connection.

The backend starts `startFleetxTripSync` at startup and every 60 seconds. It
backfills the rolling last 30 IST calendar days, including today, for every
saved Fleetx vehicle. Adjacent missing days are combined in one Fleetx
`/api/v1/trips/byNumber` request per vehicle/window. Successful batches atomically
save trips and per-day coverage. A failure resumes from saved coverage instead
of starting again, and one failed vehicle does not stop the others. Current and
previous-day trips refresh each minute to catch ongoing/cross-midnight updates;
older coverage is refreshed after 24 hours. At IST midnight the window advances.

- `dbo.Machiney_FleetX_TripHistory`: normalized trip identity, UTC epoch start/end,
  distance, start/end addresses and coordinates, upstream-reported fuel, raw JSON
  and UTC saved timestamp. Indexed by vehicle/start time for arbitrary date reads.
- `dbo.Machiney_FleetX_TripCoverage`: one checkpoint per vehicle/IST day, including
  successfully synced empty days. Missing days are distinct from no trips.
- `dbo.Machinery_FleetX_SaveTrips`: transaction and application lock per vehicle;
  updates/inserts by vehicle and stable trip key. Repeating overlapping ranges
  does not append duplicates. A stale ongoing response cannot replace a completed
  version of the same trip. String Fleetx trip IDs and bigint vehicle IDs are kept
  without converting them through unsafe JS numbers.

The supplied legacy `Machiney_FleetX_Trip` table is retained. Its identity/time
schema cannot store Fleetx string IDs and ongoing trip updates faithfully.

Authenticated endpoints:

```http
GET /api/v1/fleetx/trip-vehicles
GET /api/v1/fleetx/trip-report?vehicleNumber=EX103&from=2026-12-01&to=2026-12-28
POST /api/v1/fleetx/sync/trips
Content-Type: application/json

{"vehicleNumber":"EX103","from":"2026-12-01","to":"2026-12-28"}
```

POST without a vehicle runs the rolling backfill for all vehicles. With a vehicle
and no dates it syncs that vehicle's last 30 days. GET accepts ISO dates or epoch
milliseconds (up to 31 days, today or earlier) and selects trips starting in the
requested interval. GET never waits for Fleetx. It returns saved `trips` plus
`_storage` source, savedAt, pending, stale, coveredDays and totalDays. Missing
coverage returns HTTP 202 and Retry-After while a shared background job prepares
the range; partial saved rows remain available. Complete coverage, including a
genuinely empty range, returns HTTP 200. Failed refreshes preserve saved trips.

The vehicle list comes from SQL, with optional metadata from the saved live log.
Trip Management uses `/api/fleetx/trip-vehicles` and `/api/fleetx/trip-report`
compatibility proxy routes, polling pending ranges every few seconds and saved
ranges each minute. The existing session/date cache makes returning to a range
immediate. Its date picker includes a Last 30 days preset.

Daily fuel is enriched from saved fuel reports only. Upstream `tFuel` is retained
as reported fuel in SQL, but is not presented as a validated per-trip tank
balance. Missing fuel remains unknown.

Deploy `fleetx-trip-routes.sql` for automatic GPS playback storage. The backend
starts a separate GPS sync at startup and every minute. It fetches the last 30
IST calendar days of `/api/v1/tp/vehicles/raw-data`, newest first across saved
vehicles. `Machiney_FleetX_TripRouteDay` stores normalized playback points once
per vehicle/day (primary key), including successfully synced empty days. Points
are deduplicated by timestamp and ordered, preserving GPS gaps, fuel, speed,
ignition and available telemetry. Failed requests never replace saved days.
Today refreshes each minute, yesterday every five minutes, older days after 24
hours. Initial downloads can take time; each successful day checkpoints progress.

Authenticated `GET /api/v1/fleetx/trip-route?vehicleNumber=EX103&from=<epoch>&to=<epoch>`
reads the indexed daily snapshots and filters to the exact trip timestamps.
It never waits for Fleetx. The response is `{points, _storage}` with source,
savedAt (oldest included day), coveredDays, totalDays, stale and pending. Missing
days return 202/Retry-After; saved days return immediately even during outages.
TripPlayback uses the matching frontend proxy, polls preparation automatically,
and distinguishes pending coverage from a synced range with no GPS fixes.
The legacy timeline endpoint remains compatible for other reports.

Run `npm run test:trips`, `npm run test:fleetx`, `npm run test:fuel` and
`npm run build` in the backend. No historical trips or checkpoints are deleted.
