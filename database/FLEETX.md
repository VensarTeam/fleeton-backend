# Fleetx live ingestion

## Link Fleetx to existing ERP assets

`POST /api/v1/assets/{accnt}/{subcode}/{mjCode}/fleetx-link` accepts JSON `{ "vehicleId": "3311128" }` with the normal web bearer token. It saves an explicit mapping in `dbo.Machiney_FleetX_AssetMapping`, using the authenticated user as CreatedBy. Both records must already exist. No upstream Fleetx request or ERP asset creation occurs.

The Assets page exposes this through a Fleetx-only vehicle's quick view: **Link to ERP asset**, search/select the existing asset, then **Confirm link**. It reloads the directory after saving. Explicit mappings supply the ERP GPS badge and suppress the separate Fleetx-only row even when registrations differ.

Serializable transactions, locked ERP identity lookup and existing unique mapping constraints prevent conflicting links. Existing automatic registration matches are also protected. Repeating the same mapping is safe; replacing an existing mapping requires a separate reviewed correction rather than this endpoint. An uncertain SQL commit returns 503 and instructs the caller to refresh before retrying.

Confirmed Location 22 mappings applied for this task: TR8237 → LCV/48 (major code 2), TR1616 → VDP/116 (major code 2), EX103 → MEX/76 (major code 5). These initial requested mappings were applied through the repository with the audit actor CODEX. Later UI operations use the signed-in user's ID.

## Deployment

### ERP identities in Fuel Monitoring and Trip Management

The saved `fuel-live` and `trip-vehicles` responses include an `erpAsset` object for explicitly linked vehicles: account, subcode, major code, asset name, registration, machine serial number, project and location ID. Identities are joined from the current ERP master on each read; saved Fleetx fuel/trip/GPS source identifiers are preserved.

Report selectors, fuel tables, event graphs, trip comparison, playback labels and report exports use the ERP identity. Project matching prefers the explicit Fleetx vehicle ID over registration similarity. Missing registration is not filled with a serial number: the serial is labelled separately in the UI, with the ERP asset code as a final fallback. No fuel/trip history needs to be rewritten or downloaded again to apply a link.

Deploy to the database configured by the backend, using SSMS or sqlcmd (the files contain GO batch separators):

1. Run `fleetx-tables.sql`. Creates the nine supplied tables under dbo when absent; it does not alter existing tables.
2. Run `fleetx-save-live.sql`. Creates the epoch-to-IST function first, then creates or updates `dbo.Machinery_FleetX_SaveLive`.
   Also run `fleetx-asset-mapping.sql` to support explicit Fleetx-to-ERP links, asset GPS badges and the unregistered vehicle list. The backend database user needs SELECT and INSERT on the mapping table.
3. Grant the backend database user EXECUTE on the procedure and INSERT on `dbo.Machiney_FleetX_ApiLog` (used to record upstream failures).
4. Set `FLEETX_ACCESS_TOKEN` and/or `FLEETX_USERNAME` / `FLEETX_PASSWORD` in the backend environment, then restart the backend. The frontend's environment is separate and is not read by the backend.

Requires SQL Server 2016 SP1 or later, database compatibility level 130 or greater, and support for the supplied PAGE compression setting. Existing tables must match the supplied schema. Deploy with an account permitted to create these objects; the API never executes DDL automatically.

Call `POST /api/v1/fleetx/sync/live` on the backend with `Authorization: Bearer <web-login-token>` and no body. Swagger at `/api-docs` documents the endpoint. A successful response is:

```json
{"success":true,"apiLogId":"123","rowsReceived":25,"rowsSkipped":1,"historyRowsInserted":20}
```

`rowsSkipped` counts readings without a usable vehicle ID or timestamp, as determined by the supplied SQL procedure. Duplicate readings are deduplicated separately and are not included in that count. Repeated snapshots do not duplicate history. Older readings can populate history but cannot replace newer live status. Empty snapshots are valid and logged. The SQL procedure handles vehicle/driver/device masters, live status, tracking history and API logs. Trips, alarms and utilization tables are created from the supplied schema but are not populated by this endpoint.

Compared with the supplied SQL, the deployment files add table existence guards and explicit dbo qualification, create the timestamp function before the procedure, include the success API log in the save transaction, and return counts plus the API log ID. Raw vehicle arrays are logged by the procedure; credentials and login responses are never logged. Upstream failures log a safe error without a vehicle payload. If the database is unavailable, an API-log entry cannot be guaranteed.

The backend automatically syncs once after it starts listening and every 60 seconds afterward. It uses server-side Fleetx credentials directly, so web login expiry at midnight does not interrupt ingestion. Keep the backend process running for polling to continue. A slow sync skips overlapping timer ticks; failures are logged and the next minute retries. Scheduled and manual HTTP syncs share the same service overlap guard. Graceful shutdown stops the timer and waits for the current sync before closing the database pool.

The procedure serializes writes across backend instances and deduplicates history by vehicle ID and reading timestamp. Vehicle and live-status tables keep one row per vehicle, while devices match the supplied installation key. Each poll intentionally creates an API-log entry even when every reading is already stored. Multiple backend instances may each fetch and log the same snapshot, but the SQL lock and unique keys prevent duplicate vehicle, device and tracking-history rows.

The frontend's existing live proxy remains unchanged. Apply the SQL migration before starting the backend; an older procedure without the result contract may commit data but the API will return 503 until updated. Existing web users with a valid token can invoke the endpoint, consistent with the backend's current write-endpoint authentication.

The supplied optional ERP-equipment mapping remains a commented example. Set the correct ERP table, column, and data type before applying that mapping.

The Assets page requests `GET /api/v1/assets?includeFleetx=true` and shows unmatched Fleetx vehicles in the same table or grid as ERP assets, labelled “Fleetx · Not in ERP”. The default assets API remains ERP-only for other screens. Fleetx-only rows have source=fleetx, unique display IDs and no ERP major code; they offer read-only Fleetx details rather than ERP document, driver, edit or delete actions. The main filters and sorting apply to both sources, including Fleetx-first and GPS-installed-first sorting. No separate list or Add to ERP button is shown. Only ERP rows are saved to the shared local ERP directory cache.

The authenticated unregistered-vehicles API and optional asset.fleetxVehicleId creation field remain available to API clients. Users must supply valid ERP fields to create an asset. The asset, explicit mapping and optional document metadata commit together; unique mapping keys and a serializable transaction prevent duplicate source imports. Explicit links take precedence over registration matching in the GPS column. No ERP vehicle is created merely by displaying a Fleetx-only row.
