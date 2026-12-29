import cors from 'cors';
import express from 'express';
import { isAllowedCorsOrigin } from './config';
import { errorHandler, notFound } from './middleware/error.middleware';
import { getLiveness } from './modules/health/health.controller';
import apiRoutes from './routes';
import { createAssetOperation } from './modules/assets/create-asset.openapi';

const app = express();
app.disable('x-powered-by');
app.use(cors({
  origin(origin, callback) {
    // Browser requests send Origin. Proxies, curl, and same-origin navigations do not.
    callback(null, isAllowedCorsOrigin(origin));
  },
  credentials: true,
  methods: ['GET', 'HEAD', 'PUT', 'PATCH', 'POST', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Accept', 'Authorization'],
  exposedHeaders: ['Retry-After'],
  optionsSuccessStatus: 204,
}));
app.use(express.json());
app.get('/api-docs/openapi.json', (_req, res) => {
  res.json(openApiSpec);
});
app.get('/api-docs', (_req, res) => {
  res.type('html').send(swaggerUiHtml);
});
app.get('/health', getLiveness);
app.use('/api/v1', apiRoutes);
app.use(notFound);
app.use(errorHandler);

export default app;

const openApiSpec = {
  openapi: '3.0.3',
  info: {
    title: 'Fleeton API',
    version: '1.0.0',
    description: 'API endpoints for Fleeton.',
  },
  servers: [{ url: '/' }],
  paths: {
    '/api/v1/fleetx/fuel-trace': {
      get: { summary:'Read saved GPS and tank readings for fuel graphs',security:[{bearerAuth:[]}],
        description:'Reads the same indexed 30-day SQL GPS snapshots as trip playback. Returns points and _storage metadata immediately; 202/Retry-After means missing days are being prepared. No request waits for Fleetx.',
        parameters:['vehicleNumber','from','to'].map(name=>({name,in:'query',required:true,schema:{type:'string'}})),
        responses:{'200':{description:'Saved points and coverage metadata.'},'202':{description:'Incomplete coverage; retry automatically.'},'401':{description:'Sign in required.'}} },
    },
    '/api/v1/fleetx/trip-route': {
      get: { summary: 'Read saved GPS points for trip playback', security: [{ bearerAuth: [] }],
        description: 'Indexed SQL daily snapshots, filtered to the exact requested timestamps. Last 30 IST days are synced automatically. Reads never wait for Fleetx. Incomplete coverage returns 202 with partial points and _storage.pending; poll using Retry-After. Missing GPS is not interpolated.',
        parameters: ['vehicleNumber', 'from', 'to'].map(name => ({ name, in: 'query', required: true, schema: { type: 'string' } })),
        responses: { '200': { description: 'points and database coverage metadata.' }, '202': { description: 'GPS days are being saved in background.' }, '400': { description: 'Invalid range.' }, '401': { description: 'Sign in required.' }, '404': { description: 'Vehicle not found.' } } },
    },
    '/api/v1/fleetx/trip-vehicles': {
      get: { summary: 'Read the saved Fleetx vehicle list for Trip Management', security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'vehicles from SQL with optional saved live metadata. No Fleetx call.' }, '401': { description: 'Sign in required.' } } },
    },
    '/api/v1/fleetx/trip-report': {
      get: { summary: 'Read indexed trip history from SQL Server', security: [{ bearerAuth: [] }],
        description: 'The rolling last 30 IST days are synced automatically at startup and every minute. Today and yesterday refresh each minute; older coverage after 24 hours. Reads do not wait for Fleetx. Returns trips starting in the requested interval and _storage with source, savedAt, pending, stale, coveredDays and totalDays. Daily fuel comes from saved fuel reports; reported Fleetx tFuel is not represented as a validated per-trip balance. GPS route playback reads the separate trip-route endpoint, backed by automatic 30-day daily GPS snapshots.',
        parameters: ['vehicleNumber', 'from', 'to'].map(name => ({ name, in: 'query', required: true, schema: { type: 'string' }, description: name === 'vehicleNumber' ? 'Saved Fleetx vehicle number or license plate.' : 'YYYY-MM-DD or epoch milliseconds. Maximum 31 IST days, today or earlier.' })),
        responses: { '200': { description: 'Complete saved coverage; trips can be empty.' }, '202': { description: 'Coverage is incomplete. Saved rows are returned while preparation runs; Retry-After gives polling interval.' }, '400': { description: 'Invalid dates or vehicle.' }, '401': { description: 'Sign in required.' }, '404': { description: 'Vehicle not found.' }, '409': { description: 'Vehicle matching is ambiguous.' } } },
    },
    '/api/v1/fleetx/sync/trips': {
      post: { summary: 'Backfill/update saved Fleetx trips', security: [{ bearerAuth: [] }],
        description: 'No body runs the rolling 30-day backfill for all saved vehicles. Optional vehicleNumber targets one vehicle; optional from/to selects up to 31 days. Per-day coverage checkpoints allow restart/resume. Trip identities are upserted atomically; a stale ongoing row cannot overwrite a completed trip.',
        requestBody: { required: false, content: { 'application/json': { schema: { type: 'object', properties: { vehicleNumber: { type: 'string' }, from: { type: 'string' }, to: { type: 'string' } } } } } },
        responses: { '200': { description: 'success and sync counts or rolling range/vehicle count.' }, '401': { description: 'Sign in required.' }, '502': { description: 'Fleetx trip refresh unavailable.' } } },
    },
    '/api/v1/fleetx/diesel-prices': {
      post: {
        summary: 'Read date-specific district diesel prices for estimated spend', security: [{ bearerAuth: [] }],
        description: 'Resolves historical fill coordinates with server-side Fleetx credentials. Uses published city/district prices for the requested calendar date, including the current-day record. Successful rates persist in the existing Fleetx fuel-data table; unavailable rates remain null and are never replaced with a current or invented historical rate.',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['queries'], properties: { queries: { type: 'array', maxItems: 100, items: { type: 'object', required: ['id','date','location'], properties: { id: { type: 'string' }, date: { type: 'string', format: 'date' }, location: { type: 'string', maxLength: 1000 }, point: { type: 'object', properties: { lat: { type: 'number', minimum: -90, maximum: 90 }, lng: { type: 'number', minimum: -180, maximum: 180 } } } } } } } } } } },
        responses: { '200': { description: 'prices array with each query id and price or null.' }, '400': { description: 'Invalid price queries.' }, '401': { description: 'Sign in required.' }, '502': { description: 'Historical refueling locations unavailable.' } },
      },
    },
    '/api/v1/fleetx/fuel-report': {
      get: {
        summary: 'Read saved Fleetx fuel reports from SQL Server',
        security: [{ bearerAuth: [] }],
        description: 'Reads saved reports without waiting for Fleetx. Today, last 7 days and last 30 days are prepared automatically at startup and maintained by the scheduler. Today refreshes every minute; multi-day recent reports every five minutes. Historical source data is reusable for 24 hours. Missing ranges return HTTP 202 with _storage.pending=true and retryAfter while preparing in the background. Saved stale reports return immediately. _storage includes source, savedAt (UTC ISO or null), and stale. Range boundaries use IST. Saved source data can rebuild a missing report during upstream failures while retaining its older timestamp.',
        parameters: [
          ...['from', 'to'].map(name => ({ name, in: 'query', required: true, schema: { type: 'string' }, description: 'YYYY-MM-DD or epoch milliseconds; maximum 31 days.' })),
          { name: 'view', in: 'query', schema: { type: 'string', enum: ['summary', 'vehicles', 'analytics', 'consumption', 'utilization', 'vehicle-day', 'odometer'] } },
          { name: 'vehicleNumber', in: 'query', schema: { type: 'string' }, description: 'Required for vehicle-day and odometer.' },
          ...['vehiclesOnly', 'consumption'].map(name => ({ name, in: 'query', schema: { type: 'string', enum: ['0', '1'] } })),
        ],
        responses: { '200': { description: 'Saved report with storage freshness metadata.' }, '202': { description: 'Preparing in background. Pending values are unavailable, not zero. Retry-After and _storage.retryAfter indicate polling interval.' }, '400': { description: 'Invalid range or view.' }, '401': { description: 'Sign in required.' }, '503': { description: 'Storage unavailable.' } },
      },
    },
    '/api/v1/fleetx/sync/fuel': {
      post: { summary: 'Fetch and persist a Fleetx fuel report range', security: [{ bearerAuth: [] }],
        description: 'JSON body uses from, to, view and optional analytics flags/vehicleNumber. Fresh snapshots are reused. A unique request key prevents duplicate rows; database writes are serialized by request key.',
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', required: ['from', 'to'], properties: { from: { type: 'string' }, to: { type: 'string' }, view: { type: 'string' } } } } } },
        responses: { '200': { description: 'success and savedAt; the report was read after saving.' }, '401': { description: 'Sign in required.' }, '503': { description: 'Upstream cooldown or storage unavailable.' } } },
    },
    '/api/v1/fleetx/fuel-live': {
      get: { summary: 'Read the latest saved live vehicle snapshot for fuel reporting', security: [{ bearerAuth: [] }], responses: { '200': { description: 'vehicles array from the latest successful live SQL API log, empty if not yet synced.' }, '401': { description: 'Sign in required.' } } },
    },
    '/api/v1/fleetx/history/{kind}': {
      get: { summary: 'Read persisted vehicle fuel events, trips, alerts or timeline', security: [{ bearerAuth: [] }],
        parameters: [{ name: 'kind', in: 'path', required: true, schema: { type: 'string', enum: ['fuel-events', 'trips', 'alerts', 'timeline'] } },
          ...['from', 'to', 'vehicleNumber', 'vehicleId', 'date'].map(name => ({ name, in: 'query', schema: { type: 'string' } }))],
        responses: { '200': { description: 'Persisted history in the existing response format.' }, '400': { description: 'Invalid vehicle or date range.' }, '401': { description: 'Sign in required.' } } },
    },
    '/api/v1/fleetx/unregistered-vehicles': {
      get: {
        summary: 'List synced Fleetx vehicles not registered or explicitly linked to ERP',
        security: [{ bearerAuth: [] }],
        description: 'Excludes normalized registration/license-plate matches and explicit Fleetx-to-ERP mappings. Reads saved Fleetx data without triggering an upstream request. Includes vehicleId, vehicleNumber, licensePlate, vehicleName, deviceId, gpsStatus, fuelType and lastUpdatedAt. Sorting and search are provided in the frontend.',
        responses: {
          '200': { description: 'success and a vehicles array, empty when all vehicles are registered.' },
          '401': { description: 'Sign in required.' }, '500': { description: 'Database query failed.' },
        },
      },
    },
    '/api/v1/fleetx/sync/live': {
      post: {
        summary: 'Fetch Fleetx live vehicles and save them in SQL Server',
        description: 'Fetches the Fleetx live snapshot with server credentials and executes dbo.Machinery_FleetX_SaveLive. Updates vehicles, drivers, devices and latest status; inserts deduplicated tracking history and an API log. Individual readings with no usable vehicle ID or time are skipped by SQL. Dates are stored in IST. No request body is needed. Concurrent syncs in this process return 409; the procedure serializes database writes across processes.',
        security: [{ bearerAuth: [] }],
        responses: {
          '200': { description: 'Snapshot saved, including empty snapshots.', content: { 'application/json': { schema: {
            type: 'object', properties: {
              success: { type: 'boolean', example: true }, apiLogId: { type: 'string', example: '123' },
              rowsReceived: { type: 'integer' }, rowsSkipped: { type: 'integer' }, historyRowsInserted: { type: 'integer' },
            },
          } } } },
          '401': { description: 'Missing or expired web login token.' },
          '409': { description: 'A live sync is already running.' },
          '502': { description: 'Fleetx authentication, response format, or upstream request failed.' },
          '503': { description: 'Fleetx credentials are missing, or database save failed.' },
          '504': { description: 'Fleetx request timed out.' },
        },
      },
    },
    '/api/v1/auth/login': {
      post: {
        summary: 'Verify web credentials and email a login OTP',
        description: 'Loads an active user with a parameterized inline SQL query, then verifies the submitted password against App.Users.Pwd, falling back to the bcrypt App.Users.PasswordHash. Sends a six-digit OTP to the official email. No token or profile is returned until OTP verification. Codes expire in five minutes, allow five guesses, and have a 60-second resend cooldown.',
        operationId: 'login',
        requestBody: {
          required: true,
          content: { 'application/json': { schema: {
            type: 'object', required: ['mobileNumber', 'password'],
            properties: {
              mobileNumber: { type: 'string', pattern: '^\\d{10,12}$', example: '9876543210' },
              password: { type: 'string', format: 'password', minLength: 1, maxLength: 72, description: 'Send the original password over HTTPS, up to 72 UTF-8 bytes. The backend verifies it in memory; passwords are never sent to SQL.' },
            },
          } } },
        },
        responses: {
          '200': {
            description: 'OTP sent. Use challengeId and otp to verify.',
            content: { 'application/json': { schema: {
              type: 'object', required: ['success', 'message', 'requiresOtp', 'challengeId', 'maskedEmail', 'expiresIn', 'resendAfter'],
              properties: {
                success: { type: 'boolean', example: true },
                message: { type: 'string', example: 'Login OTP sent.' },
                requiresOtp: { type: 'boolean', example: true },
                challengeId: { type: 'string', pattern: '^[a-f0-9]{64}$' },
                maskedEmail: { type: 'string', example: 'u***@example.com' },
                expiresIn: { type: 'integer', example: 300 },
                resendAfter: { type: 'integer', example: 60 },
              },
            } } },
          },
          ...Object.fromEntries([
            ['400', 'Invalid request fields.'], ['401', 'Invalid credentials or inactive user.'],
            ['429', 'Too many attempts; retry after the Retry-After interval.'],
            ['500', 'Authentication service failed.'],
            ['503', 'OTP email service unavailable or login capacity reached.'],
          ].map(([status, description]) => [status, {
            description,
            content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' } } },
          }])),
        },
      },
    },
    '/api/v1/auth/verify-login-otp': {
      post: {
        summary: 'Verify OTP and complete web login', operationId: 'verifyLoginOtp',
        requestBody: { required: true, content: { 'application/json': { schema: {
          type: 'object', required: ['challengeId', 'otp'], properties: {
            challengeId: { type: 'string', pattern: '^[a-f0-9]{64}$' },
            otp: { type: 'string', pattern: '^\\d{6}$', example: '123456' },
          },
        } } } },
        responses: {
          '200': { description: 'Login completed. Bearer token expires at the next midnight IST (UTC+05:30).', content: { 'application/json': { schema: {
            type: 'object', required: ['success', 'message', 'token', 'tokenType', 'expiresIn', 'user'], properties: {
              success: { type: 'boolean' }, message: { type: 'string' }, token: { type: 'string' },
              tokenType: { type: 'string', example: 'Bearer' }, expiresIn: { type: 'integer', example: 3600 },
              user: { type: 'object', properties: {
                userId: { type: 'string' }, employeeId: { type: 'string', nullable: true },
                name: { type: 'string', nullable: true }, mobileNumber: { type: 'string', nullable: true },
                email: { type: 'string', nullable: true }, roleId: { type: 'integer', nullable: true },
                role: { type: 'string', nullable: true },
              } },
            },
          } } } },
          '400': { description: 'Invalid request.' }, '401': { description: 'Invalid, expired, consumed OTP or changed account.' },
          '429': { description: 'Too many attempts.' },
          '500': { description: 'Login failed. Request a new OTP.' },
        },
      },
    },
    '/api/v1/auth/resend-login-otp': {
      post: {
        summary: 'Resend login OTP after 60 seconds', operationId: 'resendLoginOtp',
        description: 'Invalidates the previous code. Retains the attempt count and original five-minute expiry.',
        requestBody: { required: true, content: { 'application/json': { schema: {
          type: 'object', required: ['challengeId'], properties: {
            challengeId: { type: 'string', pattern: '^[a-f0-9]{64}$' },
          },
        } } } },
        responses: {
          '200': { description: 'OTP resent. Same challenge response as login.' },
          '400': { description: 'Invalid request.' }, '401': { description: 'Invalid or expired challenge.' },
          '429': { description: 'Wait before resending OTP; see Retry-After.' }, '503': { description: 'OTP email service unavailable.' },
        },
      },
    },
    '/health': {
      get: {
        summary: 'Check API liveness',
        description: 'Confirms that the API process is running. Does not check SQL Server.',
        operationId: 'getLiveness',
        responses: {
          '200': {
            description: 'API process is running.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/SuccessResponse' }, example: { success: true, message: 'Fleeton API is running.' } } },
          },
        },
      },
    },
    '/api/v1/health': {
      get: {
        summary: 'Check API and SQL Server readiness',
        description: 'Runs a SELECT 1 query against SQL Server.',
        operationId: 'getReadiness',
        responses: {
          '200': {
            description: 'API and SQL Server are ready.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/SuccessResponse' }, example: { success: true, message: 'Fleeton API and SQL Server are ready.' } } },
          },
          '503': {
            description: 'SQL Server is unavailable.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' }, example: { success: false, message: 'SQL Server is unavailable.' } } },
          },
        },
      },
    },
    '/api/v1/assets/documents-status': {
      get: {
        summary: 'Get document expiry statuses grouped by asset',
        description: 'Returns five compliance documents for every asset. Optionally filter by exact project name with project (use Unassigned for assets without a project), alone or together with the asset filter. Filter one asset using both category (Accnt) and assetId (Subcode). Asset identity is the pair, not registration. Statuses use UTC calendar dates: Expired before today, Expiring Soon from today through 30 days, otherwise Valid. Null, invalid and dates on or before 1900-01-01 are Not recorded. No document files or issue dates are stored by this endpoint.',
        parameters: ['assetId', 'category', 'project'].map(name => ({ name, in: 'query', required: false, schema: { type: 'string', maxLength: name === 'project' ? 255 : 100 } })),
        responses: {
          '200': { description: 'Object containing success, asOf (YYYY-MM-DD UTC), and assets. Each asset has assetKey, assetId, category, registration, vehicleName, project and documents. Each document has type, expiryDate (nullable YYYY-MM-DD), daysRemaining (nullable integer), and status (Expired, Expiring Soon, Valid or Not recorded). No matches returns an empty assets array.' },
          '400': { description: 'Both assetId and category must be supplied together.' },
          '500': { description: 'The document status query failed.' },
        },
      },
    },
    ...Object.fromEntries(['projects', 'locations'].map(collection => [`/api/v1/${collection}`, {
      get: {
        summary: `Get ${collection}`,
        description: 'Projects and locations share the App.CompanyLocations master. locationId is the ERP location identity, not a separate project ID. Returns all records by default, including inactive ones, ordered by name then locationId. Coordinates come from active Security.CompanyLocationGeoTags records. Top-level latitude/longitude use the valid active point with highest GeoId; coordinates contains all valid active points in descending GeoId order. Missing coordinates are null with an empty coordinates array. Latitude/longitude use decimal degrees; invalid or incomplete pairs are excluded. Search matches literal text within name, shortName or projectDescription.',
        parameters: [
          { name: 'locationId', in: 'query', schema: { type: 'integer', minimum: 0, maximum: 2147483647 } },
          { name: 'active', in: 'query', schema: { type: 'boolean' } },
          { name: 'search', in: 'query', schema: { type: 'string', minLength: 1, maxLength: 200 } },
        ],
        responses: {
          '200': { description: 'Directory retrieved; no matches returns an empty array.', content: { 'application/json': { schema: {
            type: 'object', required: ['success', collection], properties: {
              success: { type: 'boolean', example: true },
              [collection]: { type: 'array', items: { $ref: '#/components/schemas/Location' } },
            },
          } } } },
          '400': { description: 'Invalid query filters.' },
          '500': { description: 'Directory query failed.' },
        },
      },
    }])),
    '/api/v1/dashboard': {
      get: {
        summary: 'Get dashboard totals, breakdowns and document renewal alerts',
        description: 'SQL-backed asset register summary, project allocation, category distribution, raw asset status counts, document status totals and the first 20 renewal alerts (oldest expiry first). Optional filters apply to asset-derived sections; projectDirectory always reports the entire location master. AssetStatus A/Active counts as active; other status codes are preserved without inferring movement or maintenance. Dates use UTC; null/invalid/1900 sentinel dates are Not recorded. Running/idle/parked, device connectivity, distance, fuel and historical trends are not inferred from the asset register; use the existing Fleetx endpoints for those readings.',
        parameters: [
          { name: 'locationId', in: 'query', description: 'ERP project/location ID', schema: { type: 'integer', minimum: 0, maximum: 2147483647 } },
          { name: 'category', in: 'query', description: 'ERP asset group code (Accnt)', schema: { type: 'string', minLength: 1, maxLength: 100 } },
        ],
        responses: {
          '200': { description: 'Dashboard data retrieved. Empty scope returns zero counts and empty breakdowns.', content: { 'application/json': { schema: {
            type: 'object', required: ['success', 'generatedAt', 'filters', 'dashboard'], properties: {
              success: { type: 'boolean', example: true }, generatedAt: { type: 'string', format: 'date-time' },
              filters: { type: 'object', properties: { locationId: { type: 'integer' }, category: { type: 'string' } } },
              dashboard: { type: 'object', required: ['asOf', 'summary', 'projectDirectory', 'assetStatuses', 'projects', 'categories', 'documents', 'renewalAlerts', 'sources'], properties: {
                asOf: { type: 'string', format: 'date' },
                summary: { type: 'object', properties: Object.fromEntries(['totalAssets', 'activeAssets', 'otherStatusAssets', 'assignedAssets', 'unassignedAssets', 'projectsWithAssets', 'categories', 'documentRenewalAlerts', 'assetsWithDocumentAlerts'].map(name => [name, { type: 'integer', minimum: 0 }])) },
                projectDirectory: { type: 'object', description: 'Unfiltered location master totals', properties: { total: { type: 'integer' }, active: { type: 'integer' } } },
                assetStatuses: { type: 'array', items: { type: 'object', properties: { status: { type: 'string' }, count: { type: 'integer' } } } },
                projects: { type: 'array', items: { type: 'object', properties: { locationId: { type: 'integer', nullable: true }, name: { type: 'string' }, assetCount: { type: 'integer' }, activeAssets: { type: 'integer' }, renewalAlerts: { type: 'integer' }, assetsWithDocumentAlerts: { type: 'integer', description: 'Vehicles with one or more expired or expiring-soon documents, counted once per vehicle.' } } } },
                categories: { type: 'array', items: { type: 'object', properties: { name: { type: 'string' }, assetCount: { type: 'integer' }, activeAssets: { type: 'integer' } } } },
                documents: { type: 'object', description: 'total, expired, expiringSoon, valid, notRecorded and byType counts; five document types per asset', additionalProperties: true },
                renewalAlerts: { type: 'object', properties: { total: { type: 'integer' }, limit: { type: 'integer', example: 20 }, items: { type: 'array', items: { type: 'object', additionalProperties: true } } } },
                sources: { type: 'object', additionalProperties: { type: 'string' } },
              } },
            },
          } } } },
          '400': { description: 'Invalid project/location or category filter.' },
          '500': { description: 'Dashboard query failed.' },
        },
      },
    },
    '/api/v1/assets/documents': {
      get: { summary: 'List active uploaded files across assets', security: [{ bearerAuth: [] }], description: 'Returns authenticated document metadata joined on the complete asset identity, with registration, vehicleName and project for the document directory. File bytes and signed links are not returned.', responses: { '200': { description: 'success and documents array, newest first.' }, '401': { description: 'Sign in required.' } } },
    },
    '/api/v1/assets/photos': {
      get: { summary: 'List shared asset photo slots', security: [{ bearerAuth: [] }], description: 'Returns photo metadata keyed by Accnt, Subcode and MjCode, newest document ID first. Includes inactive slots to prevent removed photos from being resurrected by browser migration. Private object keys and signed URLs are not included. Use the authenticated document download endpoint for short-lived links.', responses: { '200': { description: 'success and photos array.' }, '401': { description: 'Sign in required.' } } },
    },
    '/api/v1/assets/{accnt}/{subcode}/{mjCode}/documents/{documentId}': {
      parameters: ['accnt', 'subcode', 'mjCode', 'documentId'].map(name => ({ name, in: 'path', required: true, schema: { type: 'string' } })),
      delete: { summary: 'Remove an asset photo from shared galleries', security: [{ bearerAuth: [] }], description: 'Soft-deactivates an ASSET_IMAGE row matched by the complete ERP asset identity. The private object is retained for recovery. Compliance documents cannot be removed through this endpoint.', responses: { '200': { description: 'Photo deactivated.' }, '401': { description: 'Sign in required.' }, '404': { description: 'Matching active asset photo not found.' } } },
    },
    '/api/v1/assets/{accnt}/{subcode}/{mjCode}/documents': {
      parameters: ['accnt', 'subcode', 'mjCode'].map(name => ({ name, in: 'path', required: true, schema: name === 'accnt' ? { type: 'string', maxLength: 6 } : { type: 'integer', minimum: 0, maximum: 2147483647 } })),
      post: {
        summary: 'Upload an asset image or document to B3 Cloud',
        description: 'Verifies the full ERP asset identity, uploads one private object under the fleeton/assets prefix, then inserts metadata and its object key in Assets.AssetDocuments.FilePath. CreatedBy comes from the verified login token. The file is removed if metadata insertion fails. No public URL or file bytes are stored in SQL. Supports JPEG, PNG, WebP, PDF, DOCX and XLSX, up to 10 MiB; ASSET_IMAGE accepts images only. Maximum ten uploads per user per minute.',
        security: [{ bearerAuth: [] }],
        requestBody: { required: true, content: { 'multipart/form-data': { schema: {
          type: 'object', required: ['file', 'documentType', 'documentName'], additionalProperties: false,
          properties: {
            file: { type: 'string', format: 'binary' },
            documentType: { type: 'string', enum: ['ASSET_IMAGE', 'RC', 'INSURANCE', 'PUC', 'TAX', 'FITNESS', 'PERMIT', 'INVOICE', 'OTHER'] },
            documentName: { type: 'string', maxLength: 200 }, documentNo: { type: 'string', maxLength: 100 },
            issueDate: { type: 'string', format: 'date' }, expiryDate: { type: 'string', format: 'date' }, remarks: { type: 'string', maxLength: 500 },
          },
        } } } },
        responses: {
          '201': { description: 'Uploaded and saved. Returns success and document (camelCase table fields, string documentId, object-key filePath, fileSize in bytes).' },
          '400': { description: 'Invalid metadata or multipart form; expiryDate must not precede issueDate.' },
          '401': { description: 'Valid FleetOn login bearer token required.' },
          '404': { description: 'The asset identity does not exist.' },
          '413': { description: 'File exceeds 10 MiB.' }, '415': { description: 'Unsupported file contents or extension.' },
          '429': { description: 'Upload rate exceeded.' }, '502': { description: 'B3 Cloud upload failed; no SQL metadata inserted.' },
          '503': { description: 'B3 Cloud configuration is missing.' }, '500': { description: 'Metadata could not be saved; automatic cleanup was attempted.' },
        },
      },
      get: {
        summary: 'List active asset images and documents', security: [{ bearerAuth: [] }],
        responses: { '200': { description: 'Returns success and documents, including stored object keys. Empty list when the asset has no files.' }, '401': { description: 'Sign in required.' }, '404': { description: 'Asset not found.' } },
      },
    },
    '/api/v1/assets/{accnt}/{subcode}/{mjCode}/documents/{documentId}/download': {
      get: {
        summary: 'Get a private asset document download link', security: [{ bearerAuth: [] }],
        parameters: ['accnt', 'subcode', 'mjCode', 'documentId'].map(name => ({ name, in: 'path', required: true, schema: { type: 'string' } })),
        responses: { '200': { description: 'Returns success, documentId, fileName, url and expiresIn (300 seconds). Document lookup is scoped to all three asset fields.' }, '401': { description: 'Sign in required.' }, '404': { description: 'Document not found for this asset.' }, '409': { description: 'Legacy file path is not managed by this B3 integration.' }, '502': { description: 'Download link could not be created.' } },
      },
    },
    '/api/v1/assets/{accnt}/{subcode}/{mjCode}/fleetx-link': {
      post: {
        summary: 'Link a synced Fleetx vehicle to an existing ERP asset', security: [{ bearerAuth: [] }],
        description: 'Saves an explicit one-to-one mapping while preserving ERP identity and documents. Existing mappings and automatic registration matches cannot be silently replaced. Repeating the identical mapping is idempotent. The linked Fleetx-only directory row is omitted on subsequent reads.',
        parameters: ['accnt', 'subcode', 'mjCode'].map(name => ({ name, in: 'path', required: true, schema: { type: 'string' } })),
        requestBody: { required: true, content: { 'application/json': { schema: { type: 'object', additionalProperties: false, required: ['vehicleId'], properties: { vehicleId: { type: 'string' } } } } } },
        responses: { '200': { description: 'Mapping saved or already exists.' }, '400': { description: 'Invalid input.' }, '401': { description: 'Sign in required.' }, '404': { description: 'Vehicle or ERP asset not found.' }, '409': { description: 'Already mapped or matched.' }, '503': { description: 'Commit outcome uncertain; refresh before retrying.' } },
      },
    },
    '/api/v1/assets': {
      post: createAssetOperation,
      get: {
        summary: 'Get all assets',
        description: 'Returns every asset from Assets.Mast_AssetDetails, with fleetxGps containing status (installed, removed, not_recorded or ambiguous), deviceId and vehicleId (string identifiers or null). Matches synced Fleetx installations by registration or license plate, ignoring spaces, hyphens and letter case. Explicit ERP mappings take precedence. With includeFleetx=true, also appends unmatched Fleetx vehicles as display-only rows with source=fleetx and no ERP major code. Default responses remain ERP-only. Duplicate registration mappings require verification. Missing synced records do not prove a device is absent. Fleetx tables must be deployed.',
        parameters: [{ name: 'includeFleetx', in: 'query', schema: { type: 'boolean', default: false }, description: 'Include Fleetx-only vehicles in the asset directory.' }],
        operationId: 'getAssets',
        responses: {
          '200': {
            description: 'Assets retrieved successfully.',
            content: { 'application/json': { schema: { type: 'object', required: ['success', 'assets'], properties: { success: { type: 'boolean', example: true }, assets: { type: 'array', items: { type: 'object', additionalProperties: true } } } } } },
          },
          '500': {
            description: 'The asset query failed.',
            content: { 'application/json': { schema: { $ref: '#/components/schemas/ErrorResponse' }, example: { success: false, message: 'Internal server error.' } } },
          },
        },
      },
    },
  },
  components: {
    securitySchemes: { bearerAuth: { type: 'http', scheme: 'bearer', bearerFormat: 'JWT' } },
    schemas: {
      Location: {
        type: 'object', required: ['locationId', 'name', 'isActive'],
        properties: {
          locationId: { type: 'integer', example: 46 }, name: { type: 'string', nullable: true },
          shortName: { type: 'string', nullable: true }, projectDescription: { type: 'string', nullable: true },
          projectTypeId: { type: 'integer', nullable: true }, divisionId: { type: 'integer', nullable: true },
          isActive: { type: 'boolean', nullable: true }, address: { type: 'string', nullable: true },
          cityId: { type: 'integer', nullable: true }, stateId: { type: 'integer', nullable: true },
          countryId: { type: 'integer', nullable: true }, pinCode: { type: 'integer', nullable: true },
          latitude: { type: 'number', nullable: true, minimum: -90, maximum: 90, example: 17.457896591818848 },
          longitude: { type: 'number', nullable: true, minimum: -180, maximum: 180, example: 78.36718327934763 },
          coordinates: { type: 'array', items: { type: 'object', required: ['geoId', 'latitude', 'longitude'], properties: {
            geoId: { type: 'integer' }, name: { type: 'string', nullable: true },
            latitude: { type: 'number', minimum: -90, maximum: 90 }, longitude: { type: 'number', minimum: -180, maximum: 180 },
          } } },
        },
      },
      SuccessResponse: {
        type: 'object',
        required: ['success', 'message'],
        properties: { success: { type: 'boolean', example: true }, message: { type: 'string' } },
      },
      ErrorResponse: {
        type: 'object',
        required: ['success', 'message'],
        properties: { success: { type: 'boolean', example: false }, message: { type: 'string' } },
      },
    },
  },
};

const swaggerUiHtml = `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Fleeton API Docs</title>
    <link rel="stylesheet" href="https://unpkg.com/swagger-ui-dist@5/swagger-ui.css" />
  </head>
  <body>
    <div id="swagger-ui"></div>
    <script src="https://unpkg.com/swagger-ui-dist@5/swagger-ui-bundle.js"></script>
    <script>
      SwaggerUIBundle({ url: '/api-docs/openapi.json', dom_id: '#swagger-ui', deepLinking: true });
    </script>
  </body>
</html>`;
