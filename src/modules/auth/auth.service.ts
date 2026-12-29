import { createHash, timingSafeEqual } from 'node:crypto';
import sql from 'mssql';
import { compare } from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { getWebAuthConfig } from '../../config';
import { getMssqlPool } from '../../core/database/mssql.connection';
import type { ConnectIdentity } from './connect.service';

export type LoginInput = { mobileNumber: string; password: string };
export type LoginResult = {
  IsSuccess: boolean;
  Message: string;
  UserID?: string;
  EmpID?: string | null;
  UserName?: string | null;
  RoleId?: number | null;
  Role?: string | null;
  UserMobile?: string | null;
  UserOffMailId?: string | null;
};

type LoginUser = Omit<LoginResult, 'IsSuccess' | 'Message'> & { Pwd: string | null; PasswordHash: string | null };
const dummyHash = '$2b$12$byls6MT/hyiplqrFOTJ5XerGqpGy/56xP5vy0UAuOtiaIct8Oi1p.';

const sha256 = (value: string) => createHash('sha256').update(value, 'utf8').digest();

/** Match App.Users.Pwd as the Vensar Tool backend does: MD5 digest, or a plaintext value not yet migrated. */
function matchesPwd(password: string, stored: string | null | undefined): boolean {
  if (typeof stored !== 'string' || !stored.trim()) return false;
  const value = stored.trim();
  if (/^[a-f0-9]{32}$/i.test(value)) {
    const digest = createHash('md5').update(password, 'utf8').digest();
    return timingSafeEqual(digest, Buffer.from(value, 'hex'));
  }
  // A stored hash must never be accepted as the password itself.
  if (/^\$2[aby]\$/.test(value)) return false;
  return timingSafeEqual(sha256(password), sha256(stored));
}

/** Match the bcrypt App.Users.PasswordHash; a dummy comparison keeps timing uniform when it is missing. */
async function matchesPasswordHash(password: string, stored: string | null | undefined): Promise<boolean> {
  const validHash = typeof stored === 'string' && /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(stored);
  const matches = await compare(password, validHash ? stored : dummyHash);
  return validHash && matches;
}

export async function authenticate(input: LoginInput): Promise<LoginResult | undefined> {
  const pool = await getMssqlPool();
  const result = await pool.request()
    .input('MobileNumber', sql.NVarChar(12), input.mobileNumber)
    .query<LoginUser>(`
      SELECT TOP (2) U.Pwd, U.PasswordHash,
        U.UserID, U.EmpID, COALESCE(E.FirstName, U.UserName) AS UserName,
        U.UserMobile, U.UserOffMailId, userRole.RoleId, userRole.Role
      FROM App.Users AS U
      LEFT JOIN Payroll.Mast_Employees AS E ON U.EmpID = E.EmpId
      OUTER APPLY (
        SELECT TOP (1) AR.RoleID AS RoleId, AR.RoleDescription AS Role
        FROM App.UserRoles AS UR
        INNER JOIN App.ApplicationRoles AS AR ON AR.AppID = UR.AppID AND AR.RoleID = UR.RoleID
        WHERE UR.UserID = U.UserID
        ORDER BY UR.AppID, UR.RoleID
      ) AS userRole
      WHERE U.UserMobile = @MobileNumber
        AND ISNULL(U.UserActive, 0) = 1
    `);
  const user = result.recordset.length === 1 ? result.recordset[0] : undefined;
  // Either column may authenticate the user: Pwd first, then PasswordHash.
  const matches = matchesPwd(input.password, user?.Pwd)
    || await matchesPasswordHash(input.password, user?.PasswordHash);
  if (!user || !matches) return { IsSuccess: false, Message: 'Invalid mobile number or password.' };
  return {
    IsSuccess: true, Message: 'Login successful.', UserID: user.UserID,
    EmpID: user.EmpID, UserName: user.UserName, UserMobile: user.UserMobile,
    UserOffMailId: user.UserOffMailId, RoleId: user.RoleId, Role: user.Role,
  };
}

// India Standard Time is UTC+05:30 throughout the year.
export function nextMidnightIST(seconds: number) {
  return (Math.floor((seconds + 19800) / 86400) + 1) * 86400 - 19800;
}

/** Re-read profile and active status after OTP before issuing a token. */
export async function completeWebLogin(userId: string, email: string, renewalHash?: string, deadline?: number, connectIdentity?: ConnectIdentity): Promise<LoginResult & { token?: string; expiresIn?: number; expiresAt?: number; sessionEndsAt?: number }> {
  const pool = await getMssqlPool();
  const result = await pool.request().input('UserID', sql.VarChar(6), userId).query<LoginResult>(`
    SELECT U.UserID, U.EmpID, COALESCE(E.FirstName, U.UserName) AS UserName, U.UserMobile, U.UserOffMailId,
      userRole.RoleId, userRole.Role
    FROM App.Users AS U
    LEFT JOIN Payroll.Mast_Employees AS E ON U.EmpID = E.EmpId
    OUTER APPLY (
      SELECT TOP (1) AR.RoleID AS RoleId, AR.RoleDescription AS Role
      FROM App.UserRoles AS UR
      INNER JOIN App.ApplicationRoles AS AR ON AR.AppID = UR.AppID AND AR.RoleID = UR.RoleID
      WHERE UR.UserID = U.UserID ORDER BY UR.AppID, UR.RoleID
    ) AS userRole
    WHERE U.UserID = @UserID AND U.UserActive = 1
  `);
  const user = result.recordset[0];
  if (!user?.UserID || (!connectIdentity && user.UserOffMailId?.trim().toLowerCase() !== email.toLowerCase())) {
    return { IsSuccess: false, Message: 'User account changed. Please log in again.' };
  }
  const { secret } = getWebAuthConfig();
  const iat = Math.floor(Date.now() / 1000);
  const sessionEnd = Math.min(deadline ?? Infinity, nextMidnightIST(iat));
  const expiresIn = sessionEnd - iat;
  if (expiresIn <= 0) return { IsSuccess: false, Message: 'Session expired.' };
  const token = jwt.sign({ userId, renewalHash, iat, sessionEnd, roleId: user.RoleId ?? null,
    ...(connectIdentity && { connect: true, connectIdentity }) }, secret,
    { algorithm: 'HS256', subject: userId, issuer: 'fleeton', audience: 'fleeton-web', expiresIn });
  return { ...user, IsSuccess: true, Message: 'Login successful.', token, expiresIn, expiresAt: (iat + expiresIn) * 1000, sessionEndsAt: sessionEnd * 1000 };
}
