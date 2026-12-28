# Fleetx live ingestion

Deploy to the database configured by the backend, using SSMS or sqlcmd (the files contain GO batch separators):

1. Run `fleetx-tables.sql`. Creates the nine supplied tables under dbo when absent; it does not alter existing tables.
2. Run `fleetx-save-live.sql`. Creates the epoch-to-IST function first, then creates or updates `dbo.Machinery_FleetX_SaveLive`.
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
