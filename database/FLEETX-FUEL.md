# Fleetx fuel reports

Deploy `fleetx-fuel.sql` after the existing Fleetx live tables/procedure. It is
safe to rerun. The backend uses the existing `FLEETX_*` settings; no new secrets
are needed. Build/start the backend after deployment.

`dbo.Machiney_FleetX_FuelData` stores two kinds of JSON snapshots:

- `source`: Fleetx vehicle pages, fuel entries, sensor readings, alarms and analytics.
- `report`: calculated summaries, per-vehicle balances, analytics and history.

The primary key `(DataKind, RequestKey)` identifies a canonical endpoint/query.
`dbo.Machinery_FleetX_SaveFuelData` serializes concurrent writes by key and updates
the existing snapshot. Repeating a range/view does not append another record.
Different ranges/views are intentionally separate snapshots. `QueryJson`,
`RangeStart` and `RangeEnd` make the request scope inspectable. Range boundaries
are IST epoch milliseconds. `SavedAtUtc` is UTC; derived totals retain the source
report timestamp. Raw sensor requests for consumption are split into IST days;
only first/last valid daily readings are retained in calculation memory and in
compact `projection: daily-fuel-bounds-v1` source snapshots. Detailed history
retains its separate full source snapshots. Existing daily snapshots migrate
on demand, avoiding repeat downloads.

The backend starts a fuel refresh immediately and every 60 seconds, skipping
overlapping scheduler runs. Without requiring a page visit it backfills the
rolling last 30 IST calendar days (including today), and materializes Today,
7-day and 30-day vehicle, summary, consumption and analytics reports. Today
refreshes every minute; multi-day recent reports every five minutes. Historical
source snapshots expire after 24 hours. Custom ranges refresh on demand when
opened. History is loaded on demand.
Daily compact sensor snapshots are durable backfill checkpoints: if a later
day fails, the next run reuses the completed days instead of downloading them
again. A failed range does not prevent other presets from being refreshed.
Primary vehicle reports are saved first; summary and consumption totals are
derived from those saved reports without additional Fleetx requests. Analytics
then refreshes in the background. Empty sensor days remain unavailable readings,
not invented zero consumption. At IST midnight new rolling window keys are
prepared automatically; previous report snapshots are retained.
Identical in-process requests share a promise, upstream requests are serialized,
and fuel requests are paced to one per second.
HTTP 429 starts a cooldown using Retry-After (default five minutes). Failed
refreshes never replace a successful report. No deletion/retention job is enabled.

Authenticated APIs:

```http
GET /api/v1/fleetx/fuel-report?from=2026-12-28&to=2026-12-28&view=vehicles
POST /api/v1/fleetx/sync/fuel
Content-Type: application/json

{"from":"2026-12-28","to":"2026-12-28","view":"vehicles"}
```

`view` supports summary (default), vehicles, analytics, consumption, utilization
and vehicle-day. vehicle-day requires vehicleNumber; analytics supports
vehiclesOnly=1 and consumption=0. Dates can also be epoch milliseconds. Ranges
are limited to 31 days. GET reads SQL without waiting for Fleetx. A missing range
returns HTTP 202 immediately and queues one background sync, with
`_storage: {source:"database",savedAt:null,stale:true,pending:true,retryAfter}`.
Pending empty/null fields mean preparing, not a completed empty report.
A stale report returns immediately and refreshes in the background. Saved source
data can rebuild missing reports while Fleetx is unavailable, keeping an older
timestamp when stale sources were used as a fallback. The frontend polls pending
reports every 3–30 seconds and completed reports once a minute. A bounded
five-minute session/range cache avoids blank reloads when switching back to a
previously viewed range. Secondary analytics, alerts and comparisons wait for
the primary report. Exports reject pending placeholders.

`GET /api/v1/fleetx/fuel-live` reads the latest successful existing live API log.
`GET /api/v1/fleetx/history/{fuel-events|trips|alerts|timeline}` persists source
data and history responses; it accepts vehicleNumber and from/to (or date), plus
optional vehicleId for fuel events. These keep the existing response formats.

The frontend's `fuelProxy.mjs` forwards compatibility URLs to the backend and
forwards the FleetOn web bearer token. It does not authenticate to Fleetx or
calculate fuel reports. Other existing live tracking/address proxy routes are
unchanged. All Fuel Summary page data comes from the backend/SQL flow.

Run `npm run test:fuel`, `npm run test:fleetx`, and `npm run build` in the backend.
Frontend proxy/regression checks:
`node --test --test-isolation=none tests/fuelProxy.test.mjs tests/fuelConsumption.test.mjs`.
