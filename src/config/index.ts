import { resolve } from 'node:path';
import dotenv from 'dotenv';
import type { config as MssqlConfig } from 'mssql';

const root = resolve(__dirname, '../..');
dotenv.config({
  path: [resolve(root, '.env.local'), resolve(root, '.env')],
  quiet: true,
});

function readPort(name: string, defaultPort: number): number {
  const port = Number(process.env[name] || defaultPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error(`${name} must be an integer between 1 and 65535.`);
  }
  return port;
}

function requireSetting(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required.`);
  return value;
}

export function getHttpPort(): number {
  return readPort('PORT', 3001);
}

const defaultCorsOrigins = [
  'http://127.0.0.1:3001',
  'http://localhost:3001',
  'http://127.0.0.1:5173',
  'http://localhost:5173',
  'http://127.0.0.1:5174',
  'http://localhost:5174',
  'https://fleeton.vensar.in',
];

export function getCorsOrigins(): string[] {
  const configured = process.env.CORS_ORIGINS?.split(',').map((origin) => origin.trim()).filter(Boolean);
  return configured?.length ? configured : defaultCorsOrigins;
}

function isLoopbackOrigin(origin: string): boolean {
  try {
    const url = new URL(origin);
    return (url.protocol === 'http:' || url.protocol === 'https:')
      && (url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname === '[::1]' || url.hostname === '::1');
  } catch {
    return false;
  }
}

export function isAllowedCorsOrigin(origin: string | undefined): boolean {
  if (!origin) return true;
  return getCorsOrigins().includes(origin) || isLoopbackOrigin(origin);
}

export function getWebAuthConfig() {
  const secret = requireSetting('JWT_SECRET');
  if (Buffer.byteLength(secret) < 32) throw new Error('JWT_SECRET must contain at least 32 bytes.');
  return { secret, expiresIn: 3600 };
}

export function getSmtpConfig() {
  return {
    host: requireSetting('SMTP_HOST'), port: readPort('SMTP_PORT', 587),
    secure: process.env.SMTP_SECURE === 'true',
    auth: { user: requireSetting('SMTP_USER'), pass: requireSetting('SMTP_PASS') },
    from: requireSetting('SMTP_FROM_EMAIL'),
    fromName: process.env.SMTP_FROM_NAME || 'Vensar FleetON',
  };
}

export function getMssqlConfig(): MssqlConfig {
  return {
    server: process.env.DB_SERVER || 'localhost',
    port: readPort('DB_PORT', 1433),
    database: requireSetting('DB_NAME'),
    user: requireSetting('DB_USER'),
    password: requireSetting('DB_PASSWORD'),
    options: {
      encrypt: process.env.DB_ENCRYPT !== 'false',
      trustServerCertificate: process.env.DB_TRUST_CERTIFICATE === 'true',
      enableArithAbort: true,
    },
    pool: { max: 10, min: 0, idleTimeoutMillis: 30_000 },
  };
}
