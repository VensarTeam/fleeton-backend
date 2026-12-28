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
    '/api/v1/assets': {
      post: createAssetOperation,
      get: {
        summary: 'Get all assets',
        description: 'Returns every asset from Assets.Mast_AssetDetails.',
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
