# Saved fuel graphs and events

Deploy `fleetx-fuel-events.sql` after the existing live/fuel/GPS migrations.
The backend starts a separate fuel-event scheduler at startup and every minute,
covering the rolling last 30 IST calendar days for all saved Fleetx vehicles.
It uses `/api/v1/alarms/` with the saved bigint vehicle ID, one vehicle/day per
request, newest first across vehicles. Requests are serialized and paced by
three seconds. The Fleetx client's Retry-After cooldown is respected.

`Machiney_FleetX_FuelEventDay` has one atomic snapshot per vehicle/day, including
successful empty days. Events have stable content keys and are deduplicated.
Truncated, mismatched or malformed source responses never checkpoint or replace
saved days. Today refreshes each minute, yesterday every five minutes, older
days after 24 hours. Failed days resume from checkpoints. Existing exact-day
alarm sources and validated covering 7/30-day sources in
`Machiney_FleetX_FuelData` seed missing days, retaining their original source
timestamps. The complete source is validated before partitioning by IST day.

Authenticated reads:

- `GET /api/v1/fleetx/fuel-trace?vehicleNumber=EX103&from=<epoch>&to=<epoch>`:
  SQL GPS/tank points from `Machiney_FleetX_TripRouteDay`, filtered to the exact
  requested interval. The response is `{points,_storage}`.
- `GET /api/v1/fleetx/history/fuel-events?vehicleNumber=EX103&from=<epoch>&to=<epoch>`:
  SQL event snapshots, filtered and deduplicated across days. Optional vehicleId
  must match the saved vehicle. Response is `{alarms,fills,thefts,_storage}`.

Both return immediately from SQL. Missing coverage gives 202 and Retry-After;
stale saved data gives 200 while refreshing in the background. `_storage`
includes source, savedAt, pending, stale, coveredDays and totalDays. Incomplete
event ranges return null totals rather than misleading zeroes. Completed empty
ranges return genuine zero event counts.

Fuel Intelligence, hourly Summary consumption, tank analysis and fuel-level
exports use `/api/fleetx/fuel-trace`, forwarded by the frontend proxy. They no
longer use legacy timeline downloads. Event hooks publish available vehicles
without waiting for slow upstream calls, retry pending SQL ranges every five
seconds, and refresh completed data each minute. Hourly fleet totals are shown
only when all selected vehicles have complete GPS/event coverage. Daily/monthly
Summary metrics continue to read the existing saved SQL fuel reports.
Multi-day GPS payloads are compressed over the SQL connection and decompressed
asynchronously, preserving every original saved point. This avoids oversized
JSON transfer/timeouts without downsampling sensor readings. Summary trip details
also use saved trip history rather than the legacy upstream trip endpoint.

Run `npm run test:fuel-events`, `npm run test:trip-routes`, `npm run test:fuel`
and `npm run build`. Frontend checks include fuelTraceRange, hourlyFuelConsumption,
fuelProxy, reportCache, fuelMetrics, dieselRefuelling and fuelConsumption tests.
