import { createHash, randomBytes } from 'node:crypto';
import sql from 'mssql';
import { getMssqlPool } from '../../core/database/mssql.connection';
import { AuthError } from './login-otp.service';

const digest = (value: string) => createHash('sha256').update(value).digest('hex');
const token = () => randomBytes(32).toString('base64url');
const opaque = /^[A-Za-z0-9_-]{43}$/;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export interface ConnectIdentity { userId: string; projectSessionId: string; expiresAt: number }

export function connectSettings() {
  const api = process.env.CONNECT_API_URL?.replace(/\/+$/, '');
  const frontend = process.env.CONNECT_FRONTEND_URL;
  const callback = process.env.CONNECT_CALLBACK_URL;
  const secret = process.env.CONNECT_PROJECT_SECRET;
  if (!api || !frontend || !callback || !secret || secret.length < 32)
    throw new AuthError(503, 'Connect sign-in is not configured.');
  for (const raw of [api, frontend, callback]) {
    let url: URL;
    try { url = new URL(raw); } catch { throw new AuthError(503, 'Invalid Connect configuration.'); }
    const local = process.env.NODE_ENV !== 'production' && ['localhost', '127.0.0.1'].includes(url.hostname);
    if ((url.protocol !== 'https:' && !(local && url.protocol === 'http:')) || url.username || url.password || url.search || url.hash)
      throw new AuthError(503, 'Invalid Connect configuration.');
  }
  if (new URL(frontend).pathname !== '/') throw new AuthError(503, 'Connect frontend must be an origin.');
  if (new URL(callback).origin !== new URL(frontend).origin)
    throw new AuthError(503, 'Connect callback must use the frontend origin.');
  return { api, frontend, callback, secret, projectKey: process.env.CONNECT_PROJECT_KEY || 'fleet-on' };
}

interface ConnectResponse { active?: boolean; user?: { id?: string }; sessionExpiresAt?: string; projectSessionId?: string }
export async function connectCall(path: string, body: object): Promise<ConnectResponse> {
  const settings = connectSettings();
  let response: Response;
  try {
    response = await fetch(`${settings.api}${path}`, {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(5000),
      headers: { 'Content-Type': 'application/json', 'X-Project-Key': settings.projectKey, 'X-Project-Secret': settings.secret },
      body: JSON.stringify(body),
    });
  } catch { throw new AuthError(503, 'Connect is unavailable. Please try again.'); }
  if (response.status >= 500) throw new AuthError(503, 'Connect is unavailable. Please try again.');
  if (!response.ok) throw new AuthError(401, 'Connect verification failed.');
  try {
    const data = await response.json();
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('Invalid response');
    return data as ConnectResponse;
  }
  catch { throw new AuthError(503, 'Invalid Connect response.'); }
}

export async function beginConnect() {
  const settings = connectSettings();
  const browserToken = token(), state = token(), verifier = token();
  const pool = await getMssqlPool();
  await pool.request().input('hash', sql.VarChar(64), digest(browserToken))
    .input('state', sql.VarChar(43), state).input('verifier', sql.VarChar(43), verifier).query(`
      DELETE FROM App.FleetOnConnectFlows WHERE ExpiresAt <= SYSUTCDATETIME();
      INSERT INTO App.FleetOnConnectFlows (TokenHash, State, Verifier) VALUES (@hash, @state, @verifier);`);
  const location = new URL(`${settings.api}/sso/authorize`);
  for (const [key, value] of Object.entries({ projectKey: settings.projectKey, redirectUri: settings.callback, state,
    codeChallenge: createHash('sha256').update(verifier).digest('base64url') })) location.searchParams.set(key, value);
  return { browserToken, location: location.href };
}

export async function callbackConnect(browserToken: string, code: unknown, state: unknown) {
  if (typeof code !== 'string' || !opaque.test(code) || typeof state !== 'string' || !opaque.test(state))
    throw new AuthError(401, 'Invalid Connect callback.');
  const pool = await getMssqlPool();
  const flow = await pool.request().input('hash', sql.VarChar(64), digest(browserToken))
    .input('state', sql.VarChar(43), state).query<{ Verifier: string }>(`
      UPDATE App.FleetOnConnectFlows SET State = NULL OUTPUT inserted.Verifier
      WHERE TokenHash = @hash AND State = @state AND ExpiresAt > SYSUTCDATETIME();`);
  if (!flow.recordset[0]) throw new AuthError(401, 'Connect browser state expired or did not match.');
  const result = await connectCall('/sso/exchange', { code, codeVerifier: flow.recordset[0].Verifier });
  const expiresAt = Date.parse(result.sessionExpiresAt || '');
  if (result.active !== true || typeof result.user?.id !== 'string' || !uuid.test(result.user.id)
    || typeof result.projectSessionId !== 'string' || !uuid.test(result.projectSessionId) || !(expiresAt > Date.now()))
    throw new AuthError(401, 'Invalid Connect identity.');
  await pool.request().input('hash', sql.VarChar(64), digest(browserToken))
    .input('user', sql.UniqueIdentifier, result.user.id).input('session', sql.UniqueIdentifier, result.projectSessionId)
    .input('expires', sql.DateTime2, new Date(expiresAt)).query(`UPDATE App.FleetOnConnectFlows
      SET ConnectUserID = @user, ProjectSessionID = @session, ParentExpiresAt = @expires WHERE TokenHash = @hash;`);
}

export async function completeConnect(browserToken: string): Promise<ConnectIdentity> {
  const pool = await getMssqlPool();
  const result = await pool.request().input('hash', sql.VarChar(64), digest(browserToken)).query(`
    DELETE FROM App.FleetOnConnectFlows OUTPUT deleted.ConnectUserID, deleted.ProjectSessionID, deleted.ParentExpiresAt
    WHERE TokenHash = @hash AND State IS NULL AND ProjectSessionID IS NOT NULL
    AND ExpiresAt > SYSUTCDATETIME() AND ParentExpiresAt > SYSUTCDATETIME();`);
  const row = result.recordset[0];
  if (!row) throw new AuthError(401, 'Connect sign-in expired. Please try again.');
  const identity = { userId: row.ConnectUserID, projectSessionId: row.ProjectSessionID, expiresAt: new Date(row.ParentExpiresAt).getTime() };
  await assertConnect(identity);
  return identity;
}

export async function mappedConnectUser(identity: ConnectIdentity) {
  const pool = await getMssqlPool();
  const result = await pool.request().input('id', sql.UniqueIdentifier, identity.userId).query(`
    SELECT U.UserID, U.UserOffMailId FROM App.FleetOnConnectIdentities C
    JOIN App.Users U ON U.UserID = C.UserID WHERE C.ConnectUserID = @id AND U.UserActive = 1;`);
  if (!result.recordset[0]) throw new AuthError(401, 'Your Connect account is not linked to an active Fleeton account. Contact an administrator.');
  return result.recordset[0] as { UserID: string; UserOffMailId: string | null };
}

export async function assertConnect(identity: ConnectIdentity, localUserId?: string) {
  if (!identity || typeof identity.userId !== 'string' || !uuid.test(identity.userId)
    || typeof identity.projectSessionId !== 'string' || !uuid.test(identity.projectSessionId)
    || !Number.isFinite(identity.expiresAt) || identity.expiresAt <= Date.now()) throw new AuthError(401, 'Connect session expired.');
  const result = await connectCall('/sso/introspect', { projectSessionId: identity.projectSessionId });
  if (result.active !== true || typeof result.user?.id !== 'string' || result.user.id.toLowerCase() !== identity.userId.toLowerCase())
    throw new AuthError(401, 'Connect session ended. Please sign in again.');
  if (localUserId && (await mappedConnectUser(identity)).UserID !== localUserId)
    throw new AuthError(401, 'Your linked Fleeton account changed. Please sign in again.');
}
