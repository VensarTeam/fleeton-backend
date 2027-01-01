import { createHash, timingSafeEqual } from 'node:crypto';
import { Router } from 'express';
import sql from 'mssql';
import { getMssqlPool } from '../../core/database/mssql.connection';
import { AuthError } from './login-otp.service';

const router = Router();
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const localId = /^[A-Za-z0-9_-]{1,6}$/;
const hash = (value: string) => createHash('sha256').update(value).digest();
const profileSql = `SELECT TOP (25) U.UserID AS id, COALESCE(U.UserName,U.UserID) AS name,
  U.UserOffMailId AS email, COALESCE(U.UserMobile,'') AS mobile,
  COALESCE(R.Role,'Unassigned') AS role, CAST(ISNULL(U.UserActive,0) AS bit) AS active,
  C.ConnectUserID AS linkedConnectId
  FROM App.Users U LEFT JOIN App.FleetOnConnectIdentities C ON C.UserID=U.UserID
  OUTER APPLY (SELECT TOP (1) AR.RoleDescription AS Role FROM App.UserRoles UR
    JOIN App.ApplicationRoles AR ON AR.AppID=UR.AppID AND AR.RoleID=UR.RoleID
    WHERE UR.UserID=U.UserID ORDER BY UR.AppID,UR.RoleID) R`;

router.post('/:action', async (req, res) => {
  res.set('Cache-Control', 'no-store');
  try {
    const secret = process.env.CONNECT_PROVISIONING_SECRET;
    const actor = process.env.CONNECT_PROVISIONING_ACTOR_ID;
    if (!secret || secret.length < 32 || !actor || !localId.test(actor))
      throw new AuthError(503, 'FleetTrack account management is not configured.');
    const provided = req.headers['x-connect-provisioning-secret'];
    if (typeof provided !== 'string' || !timingSafeEqual(hash(provided), hash(secret))
      || req.headers['x-connect-project-key'] !== 'fleet-on')
      throw new AuthError(401, 'Invalid provisioning credentials.');
    const pool = await getMssqlPool();
    // This configured, active local identity explicitly delegates linking to Track admins.
    const actorResult = await pool.request().input('actor', sql.VarChar(6), actor)
      .query('SELECT UserID FROM App.Users WHERE UserID=@actor AND UserActive=1');
    if (!actorResult.recordset[0]) throw new AuthError(403, 'The FleetTrack provisioning actor is inactive or missing.');
    const { connectUserId, localUserId, query } = req.body || {};
    if (typeof connectUserId !== 'string' || !uuid.test(connectUserId))
      throw new AuthError(400, 'Invalid Track identity.');
    if (req.params.action !== 'query' && req.params.action !== 'link')
      throw new AuthError(400, 'Create users in FleetTrack first, then link their existing account.');
    if (query !== undefined && (typeof query !== 'string' || query.trim().length < 2 || query.length > 120))
      throw new AuthError(400, 'Search must contain 2 to 120 characters.');
    if (req.params.action === 'link') {
      if (typeof localUserId !== 'string' || !localId.test(localUserId))
        throw new AuthError(400, 'Invalid FleetTrack user ID.');
      const transaction = new sql.Transaction(pool);
      await transaction.begin();
      try {
        // A database lock serializes link checks across processes; unique constraints remain authoritative.
        const lock = await transaction.request().query(`DECLARE @result int;
          EXEC @result=sys.sp_getapplock @Resource='FleetTrack:connect-account-links',
            @LockMode='Exclusive', @LockOwner='Transaction', @LockTimeout=10000;
          SELECT @result AS result;`);
        if (lock.recordset[0].result < 0) throw new AuthError(409, 'Account linking is busy. Refresh and retry.');
        const request = () => transaction.request().input('connect', sql.UniqueIdentifier, connectUserId)
          .input('local', sql.VarChar(6), localUserId);
        const target = await request().query('SELECT UserID FROM App.Users WITH (UPDLOCK,HOLDLOCK) WHERE UserID=@local AND UserActive=1');
        if (!target.recordset[0]) throw new AuthError(404, 'Active FleetTrack account not found.');
        const conflict = await request().query(`SELECT UserID FROM App.FleetOnConnectIdentities
          WHERE (ConnectUserID=@connect AND UserID<>@local) OR (UserID=@local AND ConnectUserID<>@connect)`);
        if (conflict.recordset[0]) throw new AuthError(409, 'A selected account is already linked to another identity.');
        await request().query(`IF NOT EXISTS (SELECT 1 FROM App.FleetOnConnectIdentities WHERE ConnectUserID=@connect)
          INSERT INTO App.FleetOnConnectIdentities (ConnectUserID,UserID) VALUES (@connect,@local);`);
        await transaction.commit();
      } catch (error) { await transaction.rollback().catch(() => {}); throw error; }
    }
    const account = await pool.request().input('connect', sql.UniqueIdentifier, connectUserId)
      .query(`${profileSql} WHERE C.ConnectUserID=@connect ORDER BY U.UserID`);
    const candidates = typeof query === 'string' ? (await pool.request().input('query', sql.NVarChar(120), query.trim().toLowerCase())
      .query(`${profileSql} WHERE CHARINDEX(@query,LOWER(COALESCE(U.UserName,'')))>0
        OR CHARINDEX(@query,LOWER(COALESCE(U.UserOffMailId,'')))>0
        OR CHARINDEX(@query,COALESCE(U.UserMobile,''))>0 OR CHARINDEX(@query,LOWER(U.UserID))>0 ORDER BY U.UserID`)).recordset : [];
    res.json({ account: account.recordset[0] || null, candidates, canCreate: false,
      roles: [], projects: [], roleField: 'role', nameField: 'name', mobileField: 'mobile' });
  } catch (error) {
    if (error instanceof AuthError) res.status(error.status).json({ message: error.message });
    else res.status(503).json({ message: 'FleetTrack account management is unavailable. Refresh account status before retrying.' });
  }
});

export default router;
