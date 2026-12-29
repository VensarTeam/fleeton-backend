# Fleeton backend

Fleeton uses Node.js 24, TypeScript, Express, and a shared Microsoft SQL Server connection pool. Its `DB_*` settings follow the Vensar tool backend.

## Local setup

1. Install Node.js 24 and run `npm ci`.
2. Copy `.env.example` to `.env`. Set `DB_SERVER`, `DB_PORT`, `DB_NAME`, `DB_USER`, and `DB_PASSWORD` for an existing Fleeton database and SQL Server login. The example assumes an encrypted connection with a trusted server certificate. For a local SQL Server instance using a self-signed certificate, set `DB_TRUST_CERTIFICATE=true` in your local `.env`.
3. Run `npm run dev`. Fleeton connects to SQL Server before listening on `PORT`, which defaults to `3001`. If another app is using that port, set `PORT` to an available port in `.env` and restart the development server.

To run the compiled service, use `npm run build` followed by `npm start`.

## Fleetx live-data storage

The backend fetches and saves Fleetx live data immediately on startup and every 60 seconds using `dbo.Machinery_FleetX_SaveLive`. Repeated readings are deduplicated by vehicle ID and timestamp. `POST /api/v1/fleetx/sync/live` also triggers a manual sync with a valid web-login bearer token and no body. See [database/FLEETX.md](database/FLEETX.md) for SQL deployment order, backend credentials, returned counts, and supported tables. Run `npm run test:fleetx` to verify the integration with mocked Fleetx and SQL dependencies.

## Project layout

```text
src/
  index.ts                 Startup and shutdown
  app.ts                   Express app and middleware
  config/index.ts          Environment configuration
  core/
    database/
      mssql.connection.ts  Shared SQL Server pool
    response.ts            JSON response helpers
  middleware/              Error and 404 handling
  modules/health/          Health controllers and readiness route
  modules/assets/         Asset list controller and route
  routes/index.ts          Versioned API router mounted under /api/v1
```

For each Fleeton feature, add its router and controller under `src/modules/<feature>` and mount the router in `src/routes/index.ts`. Add service and model files in the feature folder when there is business logic or SQL access. Models can use `getMssqlPool()` and bind query inputs with `request.input()`.

## Health endpoints

| Endpoint | Purpose |
| --- | --- |
| `GET /health` | Returns HTTP 200 when the API process can serve requests. |
| `GET /api/v1/health` | Runs `SELECT 1` against SQL Server. Returns HTTP 200 on success or HTTP 503 if the query fails. |

## Web login with email OTP

`POST /api/v1/auth/login` accepts JSON:

```json
{
  "mobileNumber": "9876543210",
  "password": "your-password"
}
```

Returns an OTP challenge after successful credentials:

```json
{
  "success": true,
  "message": "Login OTP sent.",
  "requiresOtp": true,
  "challengeId": "<64-character random hex value>",
  "maskedEmail": "u***@example.com",
  "expiresIn": 300,
  "resendAfter": 60
}
```

The six-digit code is emailed to `App.Users.UserOffMailId`. An account without a valid official email cannot complete web login. The initial response contains no user profile or token.

OTP emails use the Connect email layout with FleetON branding, an inline Vensar logo, a verification code panel, and a plain-text alternative. `SMTP_FROM_NAME` controls the sender display name. `EMAIL_LOGO_PATH` optionally overrides the bundled `assets/email/logo.png`; relative paths resolve from the backend directory. Include the `assets` directory alongside `dist` when deploying the compiled service. The template states the backend's five-minute OTP lifetime.

`POST /api/v1/auth/verify-login-otp` accepts:

```json
{
  "challengeId": "<value returned by login>",
  "otp": "123456"
}
```

Returns `{ "success": true, "message": "Login successful.", "token": "<JWT>", "tokenType": "Bearer", "expiresIn": 3600, "user": { "userId": "...", "employeeId": "...", "name": "...", "mobileNumber": "...", "email": "...", "roleId": 1, "role": "..." } }`. Missing optional profile fields are null. Passwords, face data, and personal email are excluded. Tokens use HS256, issuer `fleeton`, audience `fleeton-web`, and expire at the next midnight IST (UTC+05:30). The returned expiresIn is the number of seconds remaining until midnight; expiresAt and sessionEndsAt are that deadline in Unix milliseconds. This change issues tokens for web login; existing resource routes do not yet enforce bearer authentication.

`POST /api/v1/auth/resend-login-otp` accepts `challengeId` and returns the challenge response. Resend is available after 60 seconds. It invalidates the previous code without extending the original five-minute expiry or resetting the five-attempt limit. Start credential login again after expiry or exhausted attempts.

Uses an inline SQL query with a bound `MobileNumber NVARCHAR(12)` parameter to load the active user's profile, role, `App.Users.Pwd` and `App.Users.PasswordHash`. The client sends the original password over HTTPS; the backend checks `Pwd` first (MD5 digest, or a legacy plaintext value, as in the Vensar Tool backend) and, if that does not match, checks `PasswordHash` with `bcryptjs.compare`. Either match signs the user in. Passwords are never bound to SQL. Login never updates either column. Accounts where neither column matches, and ambiguous accounts, are rejected. Hashes are excluded from API responses. The display name prefers `Payroll.Mast_Employees.FirstName`. After OTP verification the backend rechecks the active account and email before issuing the token. Login has no device restrictions, device registration, or device identifier requirement.

Login requires no stored procedure or database deployment script.

Set `JWT_SECRET` to an independent random secret of at least 32 bytes and configure `SMTP_HOST`, `SMTP_PORT`, `SMTP_SECURE`, `SMTP_USER`, `SMTP_PASS`, and `SMTP_FROM_EMAIL` in `.env` using `.env.example`. Missing or invalid configuration returns HTTP 503 before an email is sent; the backend logs the affected setting name without its value. SMTP delivery errors invalidate the challenge and return HTTP 503 with a safe email-service error; codes and credentials are never logged or returned by the API.

For Gmail, use `SMTP_HOST=smtp.gmail.com`, `SMTP_PORT=587`, and `SMTP_SECURE=false` (STARTTLS). Set `SMTP_USER` and `SMTP_FROM_EMAIL` to your full Google email address. Set `SMTP_PASS` to a Google App Password generated for that same account at https://myaccount.google.com/apppasswords after enabling 2-Step Verification. Keep the password only in `.env`, then restart the backend; changing `.env` does not automatically reload it. If your Google Workspace account does not offer App Passwords, ask your administrator whether they are allowed.

OTP challenges store a hash of the code and are bound to a random challenge ID. They are consumed before asynchronous login completion, preventing concurrent replay. If completion fails, start login again. The store is in process memory, matching the Tool backend: restarts invalidate challenges. Run a single instance; use shared challenge storage and shared rate limits before scaling to multiple workers or servers. A fresh successful credential login invalidates previous challenges for the account.

Status codes: `400` invalid input, `401` invalid credentials/inactive user, `429` rate limit, `503` email service unavailable or challenge capacity reached, and `500` service failure. The endpoint accepts 10–12 digits for mobile numbers and nonblank passwords up to 72 UTF-8 bytes to avoid bcrypt truncation. Passwords are compared exactly as entered, including spaces. Responses use `Cache-Control: no-store`. Serve over HTTPS. The process allows 10 authentication requests per IP per minute; multiple instances should enforce a shared gateway limit. Express keeps its default proxy trust setting, so forwarded IP headers cannot override the client address; configure trusted proxy addresses for your deployment if needed.

Run the authentication tests with `npm run test:auth`. Tests use stub email delivery and SQL operations; they do not send real OTPs. The frontend still needs to call these endpoints.

## Asset endpoint

| Endpoint | Purpose |
| --- | --- |
| `GET /api/v1/assets` | Returns the requested vehicle, asset, make/model, fuel, reading, location, status, transfer, invoice, and compliance fields as `{ success: true, assets: [...] }`. |

Each asset also includes `driver_id`, `driver_name`, `driver_mobile`, `driver_email`, `driver_assigned_date`, and `driver_job_status`. These come from the latest non-cancelled job allocation with an operator at the asset's current location, matched by asset group and asset ID for owned assets. Completed jobs are included, so these fields describe the latest recorded driver rather than guaranteeing a current assignment. The job status and assignment date provide that context. Assets without a qualifying allocation return null driver fields. Contact details prefer the company mobile/email and fall back to the employee mobile/email. Employee IDs retain their leading zeroes.

## API documentation

Start the backend with `npm run dev`, then open `http://localhost:3001/api-docs` to try the endpoints in Swagger UI. The page loads Swagger UI assets from unpkg, so a browser connection to that CDN is required. The raw OpenAPI document is available at `http://localhost:3001/api-docs/openapi.json`.

## Document statuses by asset

`GET /api/v1/assets/documents-status` returns `{ success, asOf, assets }`. Optional `?category=LMV&assetId=54` filters one asset; both parameters are required together. The pair corresponds to ERP `Accnt` and `Subcode` and is bound as SQL parameters.

Each asset contains `assetKey`, `assetId`, `category`, `registration`, `vehicleName`, and five `documents` (Insurance, Permit, Fitness Certificate, PUC Certificate, Road Tax). Each document has `type`, `expiryDate`, `daysRemaining`, and `status`. Status is calculated using UTC calendar days: past = Expired, today through 30 days = Expiring Soon, beyond 30 days = Valid. Null/invalid dates and dates on or before 1900-01-01 = Not recorded. This reports expiry metadata; it does not provide document files or issue dates. No matches returns an empty assets array.

Run `npm run test:documents` to verify date boundaries, missing values, asset identity, and HTTP validation.

The document-status endpoint also returns each asset's `project` and accepts an optional exact-name `project` filter, for example `?project=Head%20Office`. This can be combined with category/assetId. Use `project=Unassigned` for assets without a project.

## Projects and locations API

`GET /api/v1/projects` returns `{ success: true, projects: [...] }`. `GET /api/v1/locations` returns `{ success: true, locations: [...] }`. Both read the same ERP `App.CompanyLocations` master, including records with no assigned assets. They preserve `locationId` as the identity; there is no invented project ID or project/location hierarchy.

Each record includes `locationId`, `name`, `shortName`, `projectDescription`, `projectTypeId`, `divisionId`, `isActive`, `address`, `cityId`, `stateId`, `countryId`, and `pinCode`. Missing fields are null. Optional filters can be combined: `?active=true&search=Head`, `?active=false`, or `?locationId=46`. Search matches literal text in the name, short name or project description. Defaults include inactive entries; no matches returns an empty list. Invalid filters return HTTP 400.

Run `npm run test:locations` for directory/filter validation tests. Open `/api-docs` for the schema.

## Dashboard data API

`GET /api/v1/dashboard` returns `{ success, generatedAt, filters, dashboard }`. Optional `?locationId=46&category=LMV` filters asset-derived metrics by ERP location ID and/or asset group code.

Dashboard sections: `summary` (asset totals, active/other statuses, assignment, category/project counts and renewal alerts), `projectDirectory` (global location master total and active count), `assetStatuses` (raw ERP codes), `projects` (allocation and renewal counts by location ID), `categories` (asset distribution), `documents` (five compliance document types and their status totals), `renewalAlerts` (total, limit=20 and earliest-expiry items), and `sources`. Asset statuses A/Active count as active; unknown codes are preserved. Unmatched locations are unassigned. Document statuses use UTC and exclude 1900 sentinel dates from renewals.

The API reports current ERP register data. Running/idle/parked, device health, distance, fuel, maintenance jobs and historical trends are not available from this register query. Existing Fleetx endpoints provide live telemetry and reports. The frontend retains its original dashboard UI; Live fleet continues to use Fleetx for readings. Run `npm run test:dashboard` for aggregation/filter checks.

Projects and locations now include `latitude` and `longitude` (decimal degrees) and `coordinates: [{ geoId, name, latitude, longitude }]` from active `Security.CompanyLocationGeoTags` records. All valid active points are retained; the highest GeoId supplies the top-level coordinate pair. Inactive, invalid or incomplete coordinate pairs are excluded. Locations without coordinates remain in the result with `latitude: null`, `longitude: null`, and `coordinates: []`. Existing lookup filters and location IDs are unchanged.

## Asset image and document uploads (B3 Cloud)

The existing Bharath Cloud B3 service is configured using the same `B3_*` environment variables as the other Vensar applications. Credentials stay in server `.env`; use a dedicated `B3_ROOT_FOLDER=fleeton`. Files are uploaded privately under `fleeton/assets/{accnt}/{subcode}/{mjCode}/{uuid}.{extension}` and only that object key is stored in `Assets.AssetDocuments.FilePath`.

**Shared bucket access matters:** object private ACLs do not override a public bucket policy. Before transmitting any user file, the storage adapter uploads an empty probe in the FleetOn prefix, checks that anonymous access is denied, and removes the probe. Public/indeterminate storage fails closed with HTTP 503; no user file or SQL metadata is written. Protect the FleetOn prefix or supply a separate private bucket. Do not alter access for other projects. Private download links expire in five minutes; the stored path never contains an expiring signature.

All these routes require `Authorization: Bearer <FleetOn login token>`:

- `POST /api/v1/assets/{accnt}/{subcode}/{mjCode}/documents`: multipart form with one `file`, required `documentType` and `documentName`, optional `documentNo`, `issueDate`, `expiryDate`, and `remarks`.
- `GET /api/v1/assets/{accnt}/{subcode}/{mjCode}/documents`: list active metadata records.
- `GET /api/v1/assets/{accnt}/{subcode}/{mjCode}/documents/{documentId}/download`: get `{ success, documentId, fileName, url, expiresIn: 300 }` for a managed B3 object.

Obtain the asset account code (`Category`), numeric asset ID (`Vehicle_id`) and `MjCode` from `GET /api/v1/assets`. All three must match `Assets.Mast_AssetDetails`. `DocumentId` is generated by SQL and returned as a string to preserve bigint precision. `CreatedBy` comes from the verified token, not multipart input. Audit timestamps are generated by SQL. File size is in bytes. No table migration is needed.

Allowed document types match the table check constraint: `ASSET_IMAGE`, `RC`, `INSURANCE`, `PUC`, `TAX`, `FITNESS`, `PERMIT`, `INVOICE`, `OTHER`. Files may be JPEG/PNG/WebP images, PDF, DOCX or XLSX, at most 10 MiB. ASSET_IMAGE accepts images only. Contents are detected independently of the submitted MIME type and must match the extension. Dates use YYYY-MM-DD and expiry cannot precede issue. DocumentName <=200 characters, DocumentNo <=100, Remarks <=500. Uploads are limited to ten per user per minute in this server process.

Successful uploads return HTTP 201 and `{ success: true, document: { ...camelCase metadata } }`. B3 failure never inserts a database row; insertion failure triggers deletion of the uploaded object (including its version where returned). Cleanup failures are logged for reconciliation. Lists do not include file bytes, and downloads are scoped to the complete asset key. Existing legacy paths outside the configured prefix are not signed. The frontend Node server transparently forwards multipart requests and these read endpoints; no dashboard or asset page UI is changed by this API work.

Run `npm run test:uploads` for authenticated multipart handling, content/metadata validation, SQL binding, object version cleanup, private-prefix checks, and signed-download behavior. Tests use isolated JWTs and mocked SQL/B3; they do not create production asset-document rows.
# Create an asset with documents

`POST /api/v1/assets` requires the existing FleetOn login bearer token and
`multipart/form-data`. Send:

- `asset`: a JSON string describing the asset.
- `documents`: a JSON array string with one metadata entry per uploaded file, in
  the same order. Omit this field or send `[]` when creating an asset without files.
- `files`: repeated file parts (up to 9, each at most 10 MiB).

Example `asset` field (replace sample codes with real ERP master IDs and an unused
Subcode):

```json
{
  "accnt": "LMV",
  "subcode": 12345,
  "mjCode": 1,
  "locationId": 1,
  "assetDesc": "New vehicle",
  "regNo": "TS01AB1234",
  "machMakeId": 1,
  "machModelId": 1,
  "machCapacityId": 1
}
```

Required asset fields are shown above except `regNo`. `accnt` is the asset group
code (maximum 6 characters); `subcode` is a positive SQL integer supplied by the
caller. The database primary key is **Accnt + Subcode**, so changing `mjCode`
does not allow an existing Subcode to be reused. `mjCode` is a non-negative SQL
integer. Account group, project/location and equipment references must exist and
be active; make/model/capacity must belong to the same account and each other.

Example `documents` field, followed by a PNG file part and a PDF file part:

```json
[
  { "documentType": "ASSET_IMAGE", "documentName": "Vehicle photo" },
  {
    "documentType": "INSURANCE",
    "documentName": "Insurance policy",
    "documentNo": "POL-123",
    "issueDate": "2026-12-23",
    "expiryDate": "2027-12-22",
    "remarks": "New policy"
  }
]
```

All existing document types are supported: `ASSET_IMAGE`, `RC`, `INSURANCE`,
`PUC`, `TAX`, `FITNESS`, `PERMIT`, `INVOICE`, `OTHER`. Files must have matching
contents and extensions: JPEG, PNG, WebP, PDF, DOCX or XLSX; asset images must be
images. Existing per-asset document APIs can add more files after creation.

Additional asset fields (camelCase):

| Fields | Validation/default |
| --- | --- |
| `assetDesc` | Required, maximum 100 characters |
| `regNo`, `supplier` | Optional ASCII text, maximum 20 / 30 characters |
| `invNo`, `machSlNo`, `machChasisNo`, `feSlNo`, `reSlNo` | Optional, maximum 50 characters |
| `machApplication`, `feApplication`, `reApplication` | Optional, maximum 4000 characters |
| `quantity`, `invValue` | Non-negative numbers; default 1 / 0 |
| `lifeExpected`, `transChgs`, `erectChgs`, `capExp` | Optional non-negative numbers |
| `suppActId` | Non-negative SQL integer; default 0 (unspecified) |
| `fromLocationId` | Optional non-negative SQL integer referencing a location |
| `workingStatus`, `assetStatus` | `W`; `A` or `S`. Default `W` / `A` |
| `feMakeId`, `feModelId`, `feCapacityId`, `reMakeId`, `reModelId`, `reCapacityId` | Default 0 (unspecified). Provide each complete make/model/capacity triple together; nonzero values must match active master rows |
| `feFuelType`, `reFuelType` | Default 0 (unspecified); nonzero values must exist |
| `transferDate`, `commenceDate`, `invDate`, `insuredUpto`, `taxUpto`, `fitnessUpto`, `permitUpto`, `polutionUpto` | Optional real dates, YYYY-MM-DD, minimum 1753-01-01 (SQL datetime) |

The latest uploaded expiry date for each of insurance, tax, fitness, permit and
PUC also populates the matching asset master expiry field used by the dashboard.
Supplying a conflicting master date returns 400. `CreatedBy` comes from the
verified login token; clients cannot supply audit fields or storage paths.

All files validate before uploading. The API checks for duplicate identities
before uploading and rechecks inside a serializable SQL transaction. Private B3
uploads finish before the transaction; the asset and **all** document metadata
rows then commit together. Failed uploads or definite SQL failures remove
completed uploads, including exact object versions. Cleanup failures are logged
for reconciliation. An uncertain SQL commit returns 503 and retains files to
avoid deleting documents that a committed asset may reference: check for the
asset before retrying. The endpoint permits five attempts per user per minute.

Success returns HTTP 201 with `{ "success": true, "asset": {...}, "documents": [...] }`.
Document IDs are strings; `filePath` contains a B3 object key. Use the existing
authenticated download API for temporary signed URLs. OpenAPI examples are at
`/api-docs`. No frontend layout changes are part of this endpoint.


## Estimated diesel spend in production

Deploy the backend and frontend changes together. The browser calls authenticated `POST /api/v1/fleetx/diesel-prices`; production reverse proxies must send this path to the backend and forward JSON bodies and Authorization headers. The frontend Node proxy also forwards this path when it serves the entire site.

Set FLEETX_USERNAME and FLEETX_PASSWORD on the backend (not VITE variables). The backend resolves each historical refueling location and fetches the matching published district diesel price. Allow outbound HTTPS to api.fleetx.io and www.hindustantimes.com. Successful prices are stored in the existing dbo.Machiney_FleetX_FuelData source cache; no additional database migration is required. The UI reports failed requests with a Retry action instead of silently hiding the estimate.

Build and restart both applications after deployment. An unauthenticated POST with JSON to the pricing path should return HTTP 401 JSON; an HTML response or HTTP 404 indicates incorrect routing or an old backend deployment. Existing frontend-only /api/fuel/diesel-prices is retained as a Node-proxy compatibility alias.

Validation: node --require ts-node/register --test --test-isolation=none tests/diesel-prices.test.cjs
