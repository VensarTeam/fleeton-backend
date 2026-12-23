import { createHash, randomInt, randomBytes, timingSafeEqual } from 'node:crypto';
import nodemailer from 'nodemailer';
import { resolve } from 'node:path';
import { getSmtpConfig, getWebAuthConfig } from '../../config';
import { buildLoginCodeEmail, vensarLogoCid } from '../../mail/login-code-email';

export class AuthError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
type Identity = { userId: string; email: string; name: string };
type Pending = Identity & { digest: Buffer; expiresAt: number; sentAt: number; attempts: number; sending: boolean };
const expiryMs = 5 * 60_000;
const cooldownMs = 60_000;
const digest = (id: string, otp: string) => createHash('sha256').update(`${id}:${otp}`).digest();

export async function sendLoginEmail(identity: Identity, otp: string) {
  const { from, fromName, ...smtp } = getSmtpConfig();
  const transport = nodemailer.createTransport({ ...smtp, connectionTimeout: 10_000, socketTimeout: 15_000 });
  try {
    await transport.sendMail({
      from: { name: fromName, address: from }, to: identity.email,
      ...buildLoginCodeEmail(otp, identity.name),
      attachments: [{
        filename: 'vensar-logo.png',
        path: resolve(__dirname, '../../../', process.env.EMAIL_LOGO_PATH || 'assets/email/logo.png'),
        cid: vensarLogoCid, contentDisposition: 'inline',
      }],
    });
  } catch (error) {
    const smtpError = error as { code?: string; responseCode?: number };
    // SMTP errors can contain recipient or credential details; log only known metadata.
    const knownCodes = ['EAUTH', 'ECONNECTION', 'ETIMEDOUT', 'ESOCKET', 'EENVELOPE', 'EMESSAGE'];
    console.error('Login OTP email delivery failed.', {
      code: knownCodes.includes(smtpError.code || '') ? smtpError.code : 'SMTP_ERROR',
      responseCode: typeof smtpError.responseCode === 'number' ? smtpError.responseCode : undefined,
    });
    throw new AuthError(503, 'OTP email service is unavailable. Please contact your administrator.');
  } finally { transport.close(); }
}

/** Single-process store, matching the Tool backend. Use shared storage before scaling out. */
export function createOtpService(send = sendLoginEmail, now = Date.now) {
  const pending = new Map<string, Pending>();
  function prune() {
    for (const [id, entry] of pending) if (entry.expiresAt <= now()) pending.delete(id);
  }
  function get(id: string) {
    prune();
    const entry = pending.get(id);
    if (!entry) throw new AuthError(401, 'OTP expired or invalid. Please log in again.');
    return entry;
  }
  function response(id: string, entry: Pending) {
    return { requiresOtp: true, challengeId: id, maskedEmail: entry.email.replace(/^(.).*(@.*)$/, '$1***$2'),
      expiresIn: Math.max(0, Math.ceil((entry.expiresAt - now()) / 1000)), resendAfter: 60 };
  }
  return {
    async request(identity: Identity) {
      prune();
      for (const entry of pending.values()) {
        if (entry.userId === identity.userId && (entry.sending || now() - entry.sentAt < cooldownMs)) {
          throw new AuthError(429, 'Please wait 60 seconds before requesting another OTP.');
        }
      }
      if (pending.size >= 10_000) throw new AuthError(503, 'Login is busy. Please try again later.');
      // A new credential login invalidates every earlier code for this account.
      for (const [id, entry] of pending) if (entry.userId === identity.userId) pending.delete(id);
      const id = randomBytes(32).toString('hex');
      const otp = String(randomInt(100000, 1000000));
      const entry: Pending = { ...identity, digest: digest(id, otp), expiresAt: now() + expiryMs,
        sentAt: now(), attempts: 0, sending: true };
      pending.set(id, entry);
      try { await send(identity, otp); entry.sending = false; }
      catch (error) {
        pending.delete(id);
        throw error instanceof AuthError ? error : new AuthError(503, 'OTP delivery failed. Please try again later.');
      }
      return response(id, entry);
    },
    async resend(id: string) {
      const entry = get(id);
      if (entry.sending || now() - entry.sentAt < cooldownMs) throw new AuthError(429, 'Please wait 60 seconds before resending OTP.');
      // Keep the failed-attempt count across resends.
      if (entry.attempts >= 5) throw new AuthError(401, 'Too many invalid attempts. Please log in again.');
      const otp = String(randomInt(100000, 1000000));
      entry.sending = true;
      entry.digest = digest(id, otp);
      entry.sentAt = now();
      // Resending does not extend the credential verification window.
      try { await send(entry, otp); entry.sending = false; }
      catch (error) {
        pending.delete(id);
        throw error instanceof AuthError ? error : new AuthError(503, 'OTP delivery failed. Please try again later.');
      }
      return response(id, entry);
    },
    consume(id: string, otp: string): Identity {
      const entry = get(id);
      if (entry.sending) throw new AuthError(401, 'OTP delivery is still in progress.');
      if (++entry.attempts > 5 || !timingSafeEqual(entry.digest, digest(id, otp))) {
        if (entry.attempts >= 5) pending.delete(id);
        throw new AuthError(401, 'OTP expired or invalid. Please log in again if attempts are exhausted.');
      }
      pending.delete(id); // Consume synchronously, before any database or token operation.
      return { userId: entry.userId, email: entry.email, name: entry.name };
    },
  };
}

export const loginOtp = createOtpService();
export function validateWebAuthConfig() {
  const checks = [
    { service: 'Login service', validate: getWebAuthConfig },
    { service: 'OTP email service', validate: getSmtpConfig },
  ];
  for (const { service, validate } of checks) {
    try { validate(); }
    catch (error) {
      // Report only a known setting name, never configuration values or raw errors.
      const setting = error instanceof Error
        ? /^(JWT_SECRET|SMTP_HOST|SMTP_PORT|SMTP_USER|SMTP_PASS|SMTP_FROM_EMAIL) /.exec(error.message)?.[1]
        : undefined;
      console.error('Web login configuration is invalid.', { service, setting: setting || 'unknown' });
      throw new AuthError(503, `${service} is not configured. Please contact your administrator.`);
    }
  }
}
