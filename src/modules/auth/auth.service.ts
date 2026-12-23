import sql from 'mssql';
import { compare } from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { getWebAuthConfig } from '../../config';
import { getMssqlPool } from '../../core/database/mssql.connection';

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

type LoginUser = Omit<LoginResult, 'IsSuccess' | 'Message'> & { PasswordHash: string | null };
const dummyHash = '$2b$12$byls6MT/hyiplqrFOTJ5XerGqpGy/56xP5vy0UAuOtiaIct8Oi1p.';

export async function authenticate(input: LoginInput): Promise<LoginResult | undefined> {
  const pool = await getMssqlPool();
  const result = await pool.request()
    .input('MobileNumber', sql.NVarChar(12), input.mobileNumber)
    .query<LoginUser>(`
      SELECT TOP (2) U.PasswordHash,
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
  const validHash = typeof user?.PasswordHash === 'string'
    && /^\$2[aby]\$\d{2}\$[./A-Za-z0-9]{53}$/.test(user.PasswordHash);
  const matches = await compare(input.password, validHash ? user!.PasswordHash! : dummyHash);
  if (!user || !validHash || !matches) return { IsSuccess: false, Message: 'Invalid mobile number or password.' };
  return {
    IsSuccess: true, Message: 'Login successful.', UserID: user.UserID,
    EmpID: user.EmpID, UserName: user.UserName, UserMobile: user.UserMobile,
    UserOffMailId: user.UserOffMailId, RoleId: user.RoleId, Role: user.Role,
  };
}

/** Re-read profile and active status after OTP before issuing a token. */
export async function completeWebLogin(userId: string, email: string): Promise<LoginResult & { token?: string; expiresIn?: number }> {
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
  if (!user?.UserID || user.UserOffMailId?.trim().toLowerCase() !== email.toLowerCase()) {
    return { IsSuccess: false, Message: 'User account changed. Please log in again.' };
  }
  const { secret, expiresIn } = getWebAuthConfig();
  const token = jwt.sign({ userId, roleId: user.RoleId ?? null }, secret,
    { algorithm: 'HS256', subject: userId, issuer: 'fleeton', audience: 'fleeton-web', expiresIn });
  return { ...user, IsSuccess: true, Message: 'Login successful.', token, expiresIn };
}
