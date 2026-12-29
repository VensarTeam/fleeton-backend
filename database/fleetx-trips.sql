/* Trip history is separate from the supplied legacy Trip table: Fleetx trip IDs
   are strings, and in-progress trips need a stable upsert identity. Epochs are UTC
   milliseconds; coverage days are IST; saved timestamps are UTC. */
SET XACT_ABORT ON;
IF OBJECT_ID('dbo.Machiney_FleetX_TripHistory', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.Machiney_FleetX_TripHistory (
    VehicleId bigint NOT NULL,
    TripKey char(64) NOT NULL,
    SourceTripId nvarchar(512) NULL,
    VehicleNumber nvarchar(100) NOT NULL,
    StartMs bigint NOT NULL,
    EndMs bigint NULL,
    DistanceKm decimal(18,3) NULL,
    ReportedFuelLitres decimal(18,3) NULL,
    StartAddress nvarchar(2000) NULL,
    EndAddress nvarchar(2000) NULL,
    StartLat decimal(10,7) NULL, StartLng decimal(10,7) NULL,
    EndLat decimal(10,7) NULL, EndLng decimal(10,7) NULL,
    RawJson nvarchar(max) NOT NULL,
    SavedAtUtc datetime2(3) NOT NULL CONSTRAINT DF_FleetXTripHistory_Saved DEFAULT SYSUTCDATETIME(),
    CONSTRAINT PK_FleetXTripHistory PRIMARY KEY (VehicleId, TripKey),
    CONSTRAINT FK_FleetXTripHistory_Vehicle FOREIGN KEY (VehicleId) REFERENCES dbo.Machiney_FleetX_Vehicle(VehicleId),
    CONSTRAINT CK_FleetXTripHistory_Json CHECK (ISJSON(RawJson)=1),
    CONSTRAINT CK_FleetXTripHistory_Time CHECK (EndMs IS NULL OR EndMs>=StartMs)
  );
  CREATE INDEX IX_FleetXTripHistory_Range ON dbo.Machiney_FleetX_TripHistory(VehicleId, StartMs)
    INCLUDE (EndMs, DistanceKm, SourceTripId, SavedAtUtc);
END;
IF OBJECT_ID('dbo.Machiney_FleetX_TripCoverage', 'U') IS NULL
BEGIN
  CREATE TABLE dbo.Machiney_FleetX_TripCoverage (
    VehicleId bigint NOT NULL,
    TripDay date NOT NULL,
    SavedAtUtc datetime2(3) NOT NULL,
    CONSTRAINT PK_FleetXTripCoverage PRIMARY KEY(VehicleId, TripDay),
    CONSTRAINT FK_FleetXTripCoverage_Vehicle FOREIGN KEY(VehicleId) REFERENCES dbo.Machiney_FleetX_Vehicle(VehicleId)
  );
END;
GO
CREATE OR ALTER PROCEDURE dbo.Machinery_FleetX_SaveTrips
  @VehicleId bigint, @FromDay date, @ToDay date, @RowsJson nvarchar(max)
AS
BEGIN
  SET NOCOUNT ON;
  SET XACT_ABORT ON;
  IF @FromDay IS NULL OR @ToDay IS NULL OR @ToDay<@FromDay OR DATEDIFF(day,@FromDay,@ToDay)>=31
    THROW 50001,'Invalid trip coverage dates.',1;
  IF ISNULL(ISJSON(@RowsJson),0)<>1 OR LEFT(LTRIM(@RowsJson),1)<>'['
    THROW 50002,'Expected a trip JSON array.',1;
  DECLARE @Rows TABLE (
    TripKey char(64) PRIMARY KEY, SourceTripId nvarchar(512), VehicleNumber nvarchar(100),
    StartMs bigint NOT NULL, EndMs bigint, DistanceKm decimal(18,3), ReportedFuelLitres decimal(18,3),
    StartAddress nvarchar(2000), EndAddress nvarchar(2000),
    StartLat decimal(10,7), StartLng decimal(10,7), EndLat decimal(10,7), EndLng decimal(10,7), RawJson nvarchar(max)
  );
  INSERT @Rows SELECT * FROM OPENJSON(@RowsJson) WITH (
    TripKey char(64) '$.key', SourceTripId nvarchar(512) '$.sourceId', VehicleNumber nvarchar(100) '$.vehicleNumber',
    StartMs bigint '$.startMs', EndMs bigint '$.endMs', DistanceKm decimal(18,3) '$.distance',
    ReportedFuelLitres decimal(18,3) '$.reportedFuel', StartAddress nvarchar(2000) '$.title', EndAddress nvarchar(2000) '$.detail',
    StartLat decimal(10,7) '$.startLat', StartLng decimal(10,7) '$.startLng', EndLat decimal(10,7) '$.endLat', EndLng decimal(10,7) '$.endLng',
    RawJson nvarchar(max) '$.raw' AS JSON
  );
  DECLARE @Days TABLE(TripDay date PRIMARY KEY);
  DECLARE @Day date=@FromDay;
  WHILE @Day<=@ToDay BEGIN INSERT @Days VALUES(@Day); SET @Day=DATEADD(day,1,@Day); END;
  BEGIN TRANSACTION;
  DECLARE @LockName nvarchar(255)=CONCAT('FleetxTrips:',@VehicleId), @LockResult int;
  EXEC @LockResult=sys.sp_getapplock @Resource=@LockName,@LockMode='Exclusive',@LockOwner='Transaction',@LockTimeout=15000;
  IF @LockResult<0 BEGIN ROLLBACK; THROW 50003,'Trip save is busy.',1; END;
  UPDATE target SET SourceTripId=source.SourceTripId, VehicleNumber=source.VehicleNumber,
    StartMs=source.StartMs,EndMs=source.EndMs,DistanceKm=source.DistanceKm,ReportedFuelLitres=source.ReportedFuelLitres,
    StartAddress=source.StartAddress,EndAddress=source.EndAddress,StartLat=source.StartLat,StartLng=source.StartLng,
    EndLat=source.EndLat,EndLng=source.EndLng,RawJson=source.RawJson,SavedAtUtc=SYSUTCDATETIME()
    FROM dbo.Machiney_FleetX_TripHistory target JOIN @Rows source ON target.TripKey=source.TripKey
    WHERE target.VehicleId=@VehicleId AND (source.EndMs IS NOT NULL OR target.EndMs IS NULL);
  DECLARE @Updated int=@@ROWCOUNT;
  INSERT dbo.Machiney_FleetX_TripHistory
    (VehicleId,TripKey,SourceTripId,VehicleNumber,StartMs,EndMs,DistanceKm,ReportedFuelLitres,StartAddress,EndAddress,
     StartLat,StartLng,EndLat,EndLng,RawJson)
    SELECT @VehicleId,r.* FROM @Rows r
    WHERE NOT EXISTS(SELECT 1 FROM dbo.Machiney_FleetX_TripHistory t WHERE t.VehicleId=@VehicleId AND t.TripKey=r.TripKey);
  DECLARE @Inserted int=@@ROWCOUNT;
  UPDATE c SET SavedAtUtc=SYSUTCDATETIME() FROM dbo.Machiney_FleetX_TripCoverage c JOIN @Days d ON d.TripDay=c.TripDay
    WHERE c.VehicleId=@VehicleId;
  INSERT dbo.Machiney_FleetX_TripCoverage(VehicleId,TripDay,SavedAtUtc)
    SELECT @VehicleId,d.TripDay,SYSUTCDATETIME() FROM @Days d
    WHERE NOT EXISTS(SELECT 1 FROM dbo.Machiney_FleetX_TripCoverage c WHERE c.VehicleId=@VehicleId AND c.TripDay=d.TripDay);
  COMMIT;
  SELECT @Inserted AS inserted,@Updated AS updated,(SELECT COUNT(*) FROM @Rows) AS received;
END;
GO
