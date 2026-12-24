import { Router, type RequestHandler } from 'express';
import { failure } from '../../core/response';
import { requireWebUser } from '../../middleware/bearer.middleware';
import { createRefresh, login, verifyLoginOtp, resendLoginOtp } from './auth.controller';

/** Per-process limit. Shared deployments should enforce a shared limit at the gateway. */
export function createLoginLimiter(): RequestHandler {
  const attempts = new Map<string, { count: number; resetAt: number }>();
  const windowMs = 60_000;
  return (req, res, next) => {
    const now = Date.now();
    for (const [key, entry] of attempts) {
      if (entry.resetAt <= now) attempts.delete(key);
    }
    const key = req.ip || req.socket.remoteAddress || 'unknown';
    const entry = attempts.get(key) ?? { count: 0, resetAt: now + windowMs };
    attempts.set(key, entry);
    res.set('Cache-Control', 'no-store');
    if (++entry.count > 10) {
      res.set('Retry-After', String(Math.ceil((entry.resetAt - now) / 1000)));
      failure(res, 429, 'Too many login attempts. Try again later.');
      return;
    }
    next();
  };
}

const router = Router();
router.post('/refresh', requireWebUser, createRefresh());
router.use(createLoginLimiter());
router.post('/login', login);
router.post('/verify-login-otp', verifyLoginOtp);
router.post('/resend-login-otp', resendLoginOtp);
export default router;
