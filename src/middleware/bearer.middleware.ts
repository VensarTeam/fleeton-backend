import type { RequestHandler } from 'express';
import jwt from 'jsonwebtoken';
import { getWebAuthConfig } from '../config';
import { assertConnect } from '../modules/auth/connect.service';
import { AuthError } from '../modules/auth/login-otp.service';

export const requireWebUser: RequestHandler = async (req, res, next) => {
  res.setHeader('Cache-Control', 'no-store');
  const match = req.headers.authorization?.match(/^Bearer ([^\s]+)$/i);
  if (!match) { res.status(401).json({ success: false, message: 'Sign in to access asset documents.' }); return; }
  try {
    const payload = jwt.verify(match[1], getWebAuthConfig().secret, { algorithms: ['HS256'], issuer: 'fleeton', audience: 'fleeton-web' });
    if (typeof payload === 'string' || typeof payload.userId !== 'string' || payload.sub !== payload.userId ||
        !/^[A-Za-z0-9_-]{1,6}$/.test(payload.userId) || !Number.isSafeInteger(payload.exp)) throw new Error('Invalid user');
    res.locals.userId = payload.userId;
    res.locals.sessionEnd = payload.sessionEnd;
    res.locals.renewalHash = payload.renewalHash;
    if (payload.connect === true) {
      await assertConnect(payload.connectIdentity, payload.userId);
      res.locals.connectIdentity = payload.connectIdentity;
    }
    next();
  } catch (error) {
    if (error instanceof AuthError && error.status === 503) {
      res.status(503).json({ success: false, message: error.message }); return;
    }
    res.status(401).json({ success: false, message: 'Your session is invalid or expired. Sign in again.' });
  }
};
