import { Router, type Request, type RequestHandler } from 'express';
import { failure } from '../../core/response';
import { requireWebUser } from '../../middleware/bearer.middleware';
import { completeWebLogin } from './auth.service';
import { sendSession } from './auth.controller';
import { AuthError } from './login-otp.service';
import { beginConnect, callbackConnect, completeConnect, connectCall, connectSettings, mappedConnectUser } from './connect.service';
import { createLoginLimiter } from './auth.routes';

const router = Router();
const cookieName = () => process.env.NODE_ENV === 'production' ? '__Host-fleeton_connect_flow' : 'fleeton_connect_flow';
const cookieOptions = () => ({ httpOnly: true, secure: process.env.NODE_ENV === 'production', sameSite: 'lax' as const, path: '/' });
function browserToken(req: Request) {
  const value = req.headers.cookie?.split(';').map(part => part.trim()).find(part => part.startsWith(`${cookieName()}=`))?.slice(cookieName().length + 1);
  if (!value || !/^[A-Za-z0-9_-]{43}$/.test(value)) throw new AuthError(401, 'Connect browser session missing.');
  return value;
}
const safe = (handler: RequestHandler): RequestHandler => async (req, res, next) => {
  res.set({ 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' });
  try { await handler(req, res, next); }
  catch (error) {
    if (error instanceof AuthError) failure(res, error.status, error.message);
    else next(new Error('Connect sign-in failed.'));
  }
};
router.use(createLoginLimiter());
router.get('/start', safe(async (_req, res) => {
  const flow = await beginConnect();
  res.cookie(cookieName(), flow.browserToken, { ...cookieOptions(), maxAge: 300000 });
  res.redirect(flow.location);
}));
router.get('/callback', safe(async (req, res) => {
  const { frontend } = connectSettings();
  try {
    await callbackConnect(browserToken(req), req.query.code, req.query.state);
    res.redirect(new URL('/connect/complete', frontend).href);
  } catch {
    res.clearCookie(cookieName(), cookieOptions());
    res.redirect(new URL('/connect/complete?error=sign_in_failed', frontend).href);
  }
}));
router.post('/complete', safe(async (req, res) => {
  if (req.headers.origin !== new URL(connectSettings().frontend).origin) throw new AuthError(403, 'Origin not allowed.');
  const proof = browserToken(req);
  res.clearCookie(cookieName(), cookieOptions());
  const identity = await completeConnect(proof);
  const user = await mappedConnectUser(identity);
  const result = await completeWebLogin(user.UserID, user.UserOffMailId?.trim() || '', undefined, Math.floor(identity.expiresAt / 1000), identity);
  if (!result.IsSuccess || !result.token) throw new AuthError(401, 'Fleeton account is unavailable.');
  sendSession(res, result);
}));
router.post('/session', requireWebUser, safe(async (_req, res) => { res.json({ success: true }); }));
router.post('/logout', requireWebUser, safe(async (_req, res) => {
  if (res.locals.connectIdentity) await connectCall('/sso/logout', { projectSessionId: res.locals.connectIdentity.projectSessionId });
  res.json({ success: true });
}));
export default router;
