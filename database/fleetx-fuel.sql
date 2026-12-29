/* Fuel report/source JSON snapshots. Timestamps are UTC; report boundaries are IST epoch ms.
   A unique request key replaces the previous snapshot on refresh, never appends duplicates. */
SET XACT_ABORT ON;
IF OBJECT_ID('dbo.Machiney_FleetX_FuelData', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.Machiney_FleetX_FuelData (
    DataKind varchar(8) NOT NULL,
    RequestKey char(64) NOT NULL,
    ApiPath nvarchar(160) NOT NULL,
    QueryJson nvarchar(max) NOT NULL,
    RangeStart bigint NULL,
    RangeEnd bigint NULL,
    PayloadJson nvarchar(max) NOT NULL,
    SavedAtUtc datetime2(3) NOT NULL CONSTRAINT DF_FleetXFuel_Saved DEFAULT SYSUTCDATETIME(),
    CONSTRAINT PK_FleetXFuel PRIMARY KEY (DataKind, RequestKey),
    CONSTRAINT CK_FleetXFuel_Kind CHECK (DataKind IN ('source', 'report')),
    CONSTRAINT CK_FleetXFuel_Query CHECK (ISJSON(QueryJson) = 1),
    CONSTRAINT CK_FleetXFuel_Payload CHECK (ISJSON(PayloadJson) = 1)
  );
  CREATE INDEX IX_FleetXFuel_ReportRange ON dbo.Machiney_FleetX_FuelData
    (DataKind, RangeEnd, SavedAtUtc DESC) INCLUDE (RangeStart, ApiPath);
END;
GO
CREATE OR ALTER PROCEDURE dbo.Machinery_FleetX_SaveFuelData
  @DataKind varchar(8), @RequestKey char(64), @ApiPath nvarchar(160),
  @QueryJson nvarchar(max), @RangeStart bigint = NULL, @RangeEnd bigint = NULL,
  @PayloadJson nvarchar(max), @SavedAtUtc datetime2(3) = NULL
AS
BEGIN
  SET NOCOUNT ON;
  SET XACT_ABORT ON;
  IF @DataKind NOT IN ('source', 'report') OR ISJSON(@QueryJson) <> 1 OR ISJSON(@PayloadJson) <> 1
    THROW 50001, 'Invalid fuel data snapshot.', 1;
  BEGIN TRANSACTION;
  DECLARE @LockResult int, @LockName nvarchar(255) = CONCAT('FleetxFuel:', @DataKind, ':', @RequestKey);
  EXEC @LockResult = sys.sp_getapplock @Resource=@LockName, @LockMode='Exclusive',
    @LockOwner='Transaction', @LockTimeout=15000;
  IF @LockResult < 0
  BEGIN
    ROLLBACK;
    THROW 50002, 'Fuel data save is busy.', 1;
  END;
  UPDATE dbo.Machiney_FleetX_FuelData SET ApiPath=@ApiPath, QueryJson=@QueryJson,
    RangeStart=@RangeStart, RangeEnd=@RangeEnd, PayloadJson=@PayloadJson, SavedAtUtc=COALESCE(@SavedAtUtc, SYSUTCDATETIME())
    WHERE DataKind=@DataKind AND RequestKey=@RequestKey;
  IF @@ROWCOUNT = 0
    INSERT dbo.Machiney_FleetX_FuelData (DataKind, RequestKey, ApiPath, QueryJson, RangeStart, RangeEnd, PayloadJson, SavedAtUtc)
      VALUES (@DataKind, @RequestKey, @ApiPath, @QueryJson, @RangeStart, @RangeEnd, @PayloadJson, COALESCE(@SavedAtUtc, SYSUTCDATETIME()));
  COMMIT;
END;
GO
