# Vensar Connect sign-in

Fleeton supports `/connect/start` and `/connect/complete` on its frontend. Password and email OTP login remain available. Connect signs into an explicitly linked, active `App.Users` account; names, email addresses and Connect roles do not grant Fleeton access automatically.

## Setup

The workspace includes an operator provisioning command in `vensar-connect-backend/scripts/setup-fleeton.cjs`. Run it from that project:

```powershell
node scripts/setup-fleeton.cjs
node scripts/setup-fleeton.cjs --apply
```

The first command is a read-only plan. The second applies Fleeton's SQL schema, verifies both email and mobile for the three approved accounts (Mayur, Surendra and Ritesh), adds their mappings and Connect grants, registers the exact callback, and saves the project secret in Fleeton's ignored `.env.local`. It preserves a matching existing secret and rejects conflicting registrations or mappings. It does not enable the project launch URL.

Deploy the backend configuration from `.env.local` through the server's environment management and restart the Fleeton backend. Deploy the updated Fleeton frontend proxy and Connect frontend (`vensar-connect/dist`) as well. Never commit the environment file. Then run:

```powershell
node scripts/setup-fleeton.cjs --activate
```

Activation calls `POST https://fleeton.vensar.in/api/v1/connect/readiness` using the project secret and checks the database name and public settings against the registered client before setting the Connect launch URL. Until the live server passes this check, the project remains unavailable for launch. Its Go live control then follows Connect's database status; FleetTrack is no longer hard-coded as in progress.

The readiness endpoint is operator-only and returns no secrets. Its `X-Project-Secret` header must reach the backend through the same-origin proxy.

1. Run `database/connect-sso.sql` against Fleeton's SQL Server database.
2. Configure the backend values below. Keep the project secret on the backend only. The API URL must include Connect's API prefix, matching the other project integrations.

   ```dotenv
   CONNECT_API_URL=https://connect.vensar.in/api
   CONNECT_PROJECT_KEY=fleet-on
   CONNECT_PROJECT_SECRET=<registered project secret of at least 32 characters>
   CONNECT_FRONTEND_URL=https://fleeton.vensar.in
   CONNECT_CALLBACK_URL=https://fleeton.vensar.in/api/v1/connect/callback
   ```

3. Register the exact callback URL for `fleet-on` in Connect and grant the intended users project access. Set its project launch URL to `https://fleeton.vensar.in/connect/start`. Only mark the project ready once setup and sign-in have been verified.
4. Insert administrator-approved account mappings using parameters, for example:

   ```sql
   INSERT INTO App.FleetOnConnectIdentities (ConnectUserID, UserID)
   VALUES (@ConnectUserID, @FleetonUserID);
   ```

5. Set frontend `FLEETON_API_URL` to Fleeton's backend origin and run the frontend Node server (`node server.mjs`); it proxies `/api/v1/connect/*`, including callbacks, cookies and redirects. A static-only deployment must provide equivalent same-origin proxy routing before its SPA fallback.

For development, use `http://localhost:5173` for the frontend and `http://localhost:5173/api/v1/connect/callback` for the callback, with a separately registered development client. HTTP is accepted only for loopback hosts outside production. The callback must use the same frontend origin so its browser cookie reaches completion.

## Session behavior

The flow uses a five-minute HttpOnly, SameSite=Lax browser cookie, hashed flow tokens, one-use state and PKCE. Callback credentials are exchanged server-side and never returned as frontend URL tokens. SQL-backed flow state supports multiple API processes.

Fleeton issues its own JWT using the existing account profile and roles. Its lifetime is capped by both the Connect parent session and Fleeton's midnight IST cutoff. Connect sessions cannot use the OTP renewal endpoint. Every protected API request introspects the parent session and rechecks the active account mapping. The frontend also checks every 15 seconds and on focus. Temporary Connect failures return 503; ended sessions return 401. Sign out clears browser state immediately and requests Connect logout, which currently ends the parent Connect session across projects.

Before deployment, verify a granted and linked user can enter the dashboard, an unlinked user cannot, callback replay fails, and signing out of Connect removes Fleeton access. Run backend `npm run test:auth` and frontend `npm run test:auth` for automated coverage. Live sign-in requires the registered secret, schema and account mappings.
