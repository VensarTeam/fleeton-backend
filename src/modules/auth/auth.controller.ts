import { createHash, randomBytes } from 'node:crypto';
import type { RequestHandler, Response } from 'express';
import { failure } from '../../core/response';
import { authenticate, completeWebLogin } from './auth.service';
import { AuthError, loginOtp, validateWebAuthConfig } from './login-otp.service';

export function createLogin(authenticateUser = authenticate, otpService = loginOtp, validateConfig = validateWebAuthConfig): RequestHandler {
  return async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const { mobileNumber, password } = req.body ?? {};
    if (typeof mobileNumber !== 'string' || !/^\d{10,12}$/.test(mobileNumber.trim())
      || typeof password !== 'string' || !password.trim() || Buffer.byteLength(password, 'utf8') > 72) {
      failure(res, 400, 'Provide a 10–12 digit mobileNumber and a password of 1–72 UTF-8 bytes.');
      return;
    }

    try {
      const result = await authenticateUser({ mobileNumber: mobileNumber.trim(), password });
      if (!result) throw new Error('Login procedure returned no result.');
      if (!result.IsSuccess) {
        if (result.Message === 'Invalid mobile number or password.') {
          failure(res, 401, 'Invalid mobile number or password.');
        } else {
          throw new Error('Login procedure failed.');
        }
        return;
      }
      if (!result.UserID) throw new Error('Login procedure returned no user ID.');
      const email = result.UserOffMailId?.trim();
      if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
        failure(res, 400, 'Email is not configured for this user. Please contact admin.');
        return;
      }
      validateConfig();
      const challenge = await otpService.request({ userId: result.UserID, email, name: result.UserName || result.UserID });
      res.json({ success: true, message: 'Login OTP sent.', ...challenge });
    } catch (error) {
      if (error instanceof AuthError) {
        if (error.status === 429) res.set('Retry-After', '60');
        failure(res, error.status, error.message);
        return;
      }
      next(new Error('Login authentication failed.'));
    }
  };
}

export function createVerifyLoginOtp(otpService = loginOtp, complete = completeWebLogin): RequestHandler {
  return async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const { challengeId, otp } = req.body ?? {};
    if (typeof challengeId !== 'string' || !/^[a-f0-9]{64}$/.test(challengeId)
      || typeof otp !== 'string' || !/^\d{6}$/.test(otp)) {
      failure(res, 400, 'Provide challengeId and a six-digit otp.');
      return;
    }
    try {
      const identity = otpService.consume(challengeId, otp);
      const proof = randomBytes(32).toString('hex');
      const result = await complete(identity.userId, identity.email.trim(), digest(proof));
      if (!result.IsSuccess) {
        failure(res, 401, result.Message);
        return;
      }

      if (!result.UserID || !result.token) throw new Error('Incomplete login result.');

      res.cookie('fleeton_renew', proof, {
        path: '/api/v1/auth/refresh', httpOnly: true, sameSite: 'strict',
        secure: req.secure || process.env.NODE_ENV === 'production', maxAge: (result.expiresIn ?? 3600) * 1000,
      });
      sendSession(res, result);
    } catch (error) {
      if (error instanceof AuthError) { failure(res, error.status, error.message); return; }
      // Database errors can include request parameters; keep credentials out of logs.
      next(new Error('Login authentication failed.'));
    }
  };
}

export function createResendLoginOtp(otpService = loginOtp): RequestHandler {
  return async (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const { challengeId } = req.body ?? {};
    if (typeof challengeId !== 'string' || !/^[a-f0-9]{64}$/.test(challengeId)) {
      failure(res, 400, 'Provide challengeId.'); return;
    }
    try { res.json({ success: true, message: 'Login OTP sent.', ...await otpService.resend(challengeId) }); }
    catch (error) {
      if (error instanceof AuthError) {
        if (error.status === 429) res.set('Retry-After', '60');
        failure(res, error.status, error.message); return;
      }
      next(new Error('OTP delivery failed.'));
    }
  };
}

export const login = createLogin();
export const verifyLoginOtp = createVerifyLoginOtp();
export const resendLoginOtp = createResendLoginOtp();

function digest(proof: string) {
  return createHash('sha256').update(proof).digest('hex');
}

export function sendSession(res: Response, result: Awaited<ReturnType<typeof completeWebLogin>>) {
  res.json({
    success: true,
    message: 'Login successful.',
    token: result.token,
    tokenType: 'Bearer',
    expiresIn: result.expiresIn,
    expiresAt: result.expiresAt,
    sessionEndsAt: result.sessionEndsAt,
    user: {
      userId: result.UserID,
      employeeId: result.EmpID ?? null,
      name: result.UserName ?? null,
      mobileNumber: result.UserMobile ?? null,
      email: result.UserOffMailId ?? null,
      roleId: result.RoleId ?? null,
      role: result.Role ?? null,
    },
  });
}

// Keep the same browser binding across renewals so concurrent tabs stay valid.
export function createRefresh(complete = completeWebLogin): RequestHandler {
  return async (req, res, next) => {
    const proof = req.headers.cookie?.match(/(?:^|; *)fleeton_renew=([a-f0-9]{64})(?:;|$)/)?.[1];
    const email = req.body?.email;
    if (!Number.isSafeInteger(res.locals.sessionEnd) || !proof || digest(proof) !== res.locals.renewalHash || typeof email !== 'string' || !email) {
      failure(res, 401, 'Please sign in again.');
      return;
    }
    try {
      const result = await complete(res.locals.userId, email.trim(), digest(proof), res.locals.sessionEnd);
      if (!result.IsSuccess || !result.token || !result.expiresIn) {
        failure(res, 401, 'Please sign in again.');
        return;
      }
      res.cookie('fleeton_renew', proof, {
        path: '/api/v1/auth/refresh', httpOnly: true, sameSite: 'strict',
        secure: req.secure || process.env.NODE_ENV === 'production', maxAge: result.expiresIn * 1000,
      });
      sendSession(res, result);
    } catch {
      next(new Error('Session renewal failed.'));
    }
  };
}
