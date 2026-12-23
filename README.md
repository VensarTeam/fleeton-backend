# Fleeton backend

Fleeton uses Node.js 24, TypeScript, Express, and a shared Microsoft SQL Server connection pool. Its `DB_*` settings follow the Vensar tool backend.

## Local setup

1. Install Node.js 24 and run `npm ci`.
2. Copy `.env.example` to `.env`. Set `DB_SERVER`, `DB_PORT`, `DB_NAME`, `DB_USER`, and `DB_PASSWORD` for an existing Fleeton database and SQL Server login. The example assumes an encrypted connection with a trusted server certificate. For a local SQL Server instance using a self-signed certificate, set `DB_TRUST_CERTIFICATE=true` in your local `.env`.
3. Run `npm run dev`. Fleeton connects to SQL Server before listening on `PORT`, which defaults to `3001`. If another app is using that port, set `PORT` to an available port in `.env` and restart the development server.

To run the compiled service, use `npm run build` followed by `npm start`.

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

Returns `{ "success": true, "message": "Login successful.", "token": "<JWT>", "tokenType": "Bearer", "expiresIn": 3600, "user": { "userId": "...", "employeeId": "...", "name": "...", "mobileNumber": "...", "email": "...", "roleId": 1, "role": "..." } }`. Missing optional profile fields are null. Passwords, face data, and personal email are excluded. Tokens use HS256, issuer `fleeton`, audience `fleeton-web`, and a one-hour expiry. This change issues tokens for web login; existing resource routes do not yet enforce bearer authentication.

`POST /api/v1/auth/resend-login-otp` accepts `challengeId` and returns the challenge response. Resend is available after 60 seconds. It invalidates the previous code without extending the original five-minute expiry or resetting the five-attempt limit. Start credential login again after expiry or exhausted attempts.

Uses an inline SQL query with a bound `MobileNumber NVARCHAR(12)` parameter to load the active user's profile, role and `App.Users.PasswordHash`. The client sends the original password over HTTPS; the backend verifies it with `bcryptjs.compare`. Passwords are never bound to SQL. The legacy `Pwd` digest is not used, and there is no plaintext fallback. Missing or unsupported bcrypt hashes and ambiguous accounts are rejected. Hashes are excluded from API responses. The display name prefers `Payroll.Mast_Employees.FirstName`. After OTP verification the backend rechecks the active account and email before issuing the token. Login has no device restrictions, device registration, or device identifier requirement.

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
