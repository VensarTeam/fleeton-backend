import cors from 'cors';
import express from 'express';
import { errorHandler, notFound } from './middleware/error.middleware';
import { getLiveness } from './modules/health/health.controller';
import apiRoutes from './routes';

const app = express();
app.disable('x-powered-by');
app.use(cors());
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
    '/api/v1/auth/login': {
      post: {
        summary: 'Verify web credentials and email a login OTP',
        description: 'Loads an active user with a parameterized inline SQL query, then verifies the submitted password against App.Users.PasswordHash using bcrypt. Sends a six-digit OTP to the official email. No token or profile is returned until OTP verification. Codes expire in five minutes, allow five guesses, and have a 60-second resend cooldown.',
        operationId: 'login',
        requestBody: {
          required: true,
          content: { 'application/json': { schema: {
            type: 'object', required: ['mobileNumber', 'password'],
            properties: {
              mobileNumber: { type: 'string', pattern: '^\\d{10,12}$', example: '9876543210' },
              password: { type: 'string', format: 'password', minLength: 1, maxLength: 72, description: 'Send the original password over HTTPS, up to 72 UTF-8 bytes. The backend verifies it using bcrypt; passwords are never sent to SQL.' },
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
          '200': { description: 'Login completed. Bearer token expires in one hour.', content: { 'application/json': { schema: {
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
    '/api/v1/assets': {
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
    schemas: {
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
