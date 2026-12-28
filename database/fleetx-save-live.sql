-- Deploy after fleetx-tables.sql. Function precedes its dependent procedure.
CREATE OR ALTER FUNCTION dbo.fnc_FleetX_EpochToIST (@EpochMs BIGINT)
RETURNS DATETIME2(3)
AS
BEGIN
    -- Seconds and ms are added separately: DATEADD takes INT, so raw ms overflows
    RETURN CASE WHEN @EpochMs BETWEEN 1 AND 4102444800000 THEN
        DATEADD(MINUTE, 330,
            DATEADD(MILLISECOND, CAST(@EpochMs % 1000 AS INT),
                DATEADD(SECOND, CAST(@EpochMs % 86400000 / 1000 AS INT),
                    DATEADD(DAY, CAST(@EpochMs / 86400000 AS INT),
                        CAST('1970-01-01' AS DATETIME2(3))))))
    END;
END
GO


CREATE OR ALTER PROCEDURE dbo.Machinery_FleetX_SaveLive
    @Json NVARCHAR(MAX)
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;

    DECLARE @Now DATETIME2(3) = DATEADD(MINUTE, 330, SYSUTCDATETIME()),
            @Received INT = 0, @Usable INT = 0, @HistoryInserted INT = 0;

    BEGIN TRY
        IF ISNULL(ISJSON(@Json), 0) = 0
            THROW 50001, 'FleetX response is not valid JSON.', 1;
        IF LEFT(LTRIM(REPLACE(REPLACE(REPLACE(@Json,CHAR(13),' '),CHAR(10),' '),CHAR(9),' ')), 1) <> '['
            THROW 50002, 'FleetX response must be a JSON array of vehicles.', 1;

        /* Read as text, then TRY_CONVERT: one bad value cannot fail the batch */
        SELECT
            VehicleId     = NULLIF(TRY_CONVERT(BIGINT, j.vehicleId), 0),
            VehicleNumber = NULLIF(LEFT(j.vehicleNumber, 30), ''),
            LicensePlate  = NULLIF(LEFT(j.licensePlate, 30), ''),
            VehicleName   = NULLIF(LEFT(j.vehicleName, 100), ''),
            AccountId     = TRY_CONVERT(BIGINT, j.accountId),
            GroupId       = NULLIF(TRY_CONVERT(BIGINT, j.groupId), 0),
            FuelType      = NULLIF(LEFT(j.fuelType, 20), ''),
            DriverId      = NULLIF(TRY_CONVERT(BIGINT, j.driverId), 0),
            DriverName    = NULLIF(LEFT(j.driverName, 150), ''),
            DeviceId      = NULLIF(LEFT(j.deviceId, 60), ''),
            LastDeviceId  = NULLIF(LEFT(j.lastDeviceId, 60), ''),
            DeviceType    = NULLIF(LEFT(j.[type], 30), ''),
            InstallDate   = dbo.fnc_FleetX_EpochToIST(TRY_CONVERT(BIGINT, j.deviceInstallDate)),
            RemovedDate   = dbo.fnc_FleetX_EpochToIST(TRY_CONVERT(BIGINT, j.deviceRemovedDate)),
            TempSensor    = TRY_CONVERT(BIT, j.tempSensor),
            FuelSensor    = TRY_CONVERT(BIT, j.fuelSensor),
            DoorSensor    = TRY_CONVERT(BIT, j.doorSensor),
            Immobiliser   = TRY_CONVERT(BIT, j.immobiliser),
            AccCable      = TRY_CONVERT(BIT, j.accCable),
            YCable        = TRY_CONVERT(BIT, j.ycable),
            ExtCable      = TRY_CONVERT(BIT, j.extensionCable),
            DataTime      = COALESCE(dbo.fnc_FleetX_EpochToIST(TRY_CONVERT(BIGINT, j.lastUpdatedAt)),
                                     TRY_CONVERT(DATETIME2(3), NULLIF(j.[timeStamp], ''), 120)),
            LastStatusTime = dbo.fnc_FleetX_EpochToIST(TRY_CONVERT(BIGINT, j.lastStatusTime)),
            LastAccOn     = dbo.fnc_FleetX_EpochToIST(TRY_CONVERT(BIGINT, j.lastAccOn)),
            Latitude      = TRY_CONVERT(DECIMAL(10,7), j.latitude),
            Longitude     = TRY_CONVERT(DECIMAL(10,7), j.longitude),
            Speed         = TRY_CONVERT(DECIMAL(7,2), j.speed),
            Course        = TRY_CONVERT(DECIMAL(5,2), j.course),
            IsGpsValid    = TRY_CONVERT(BIT, j.valid),
            [Address]     = NULLIF(LEFT(j.[address], 500), ''),
            [Status]      = NULLIF(LEFT(j.[status], 50), ''),
            ActualStatus  = NULLIF(LEFT(j.actualStatus, 50), ''),
            CurrentStatus = NULLIF(LEFT(j.currentStatus, 30), ''),
            TotalOdometer = TRY_CONVERT(DECIMAL(18,3), j.totalOdometer),
            CurrentOdometer = TRY_CONVERT(DECIMAL(18,3), j.currentOdometer),
            TotalFuel     = TRY_CONVERT(DECIMAL(18,3), j.totalFuelConsumption),
            CurrentFuel   = TRY_CONVERT(DECIMAL(18,3), j.currentFuelConsumption),
            Mileage       = TRY_CONVERT(DECIMAL(10,3), j.mileage),
            Sos           = TRY_CONVERT(BIT, j.sos),
            AlarmCount    = TRY_CONVERT(INT, j.alarms),
            ActiveAlarms  = COALESCE(j.alarmJson, j.alarmText),
            DtcCount      = TRY_CONVERT(INT, j.dtc),
            Score         = TRY_CONVERT(DECIMAL(6,2), j.score),
            OtherAttributes = COALESCE(j.otherJson, j.otherText)
        INTO #Raw
        FROM OPENJSON(@Json) WITH
        (
            vehicleId NVARCHAR(50), vehicleNumber NVARCHAR(100), licensePlate NVARCHAR(100),
            vehicleName NVARCHAR(200), accountId NVARCHAR(50), groupId NVARCHAR(50), fuelType NVARCHAR(50),
            driverId NVARCHAR(50), driverName NVARCHAR(200),
            deviceId NVARCHAR(100), lastDeviceId NVARCHAR(100), [type] NVARCHAR(100),
            deviceInstallDate NVARCHAR(50), deviceRemovedDate NVARCHAR(50),
            tempSensor NVARCHAR(10), fuelSensor NVARCHAR(10), doorSensor NVARCHAR(10), immobiliser NVARCHAR(10),
            accCable NVARCHAR(10), ycable NVARCHAR(10), extensionCable NVARCHAR(10),
            lastUpdatedAt NVARCHAR(50), [timeStamp] NVARCHAR(50), lastStatusTime NVARCHAR(50), lastAccOn NVARCHAR(50),
            latitude NVARCHAR(50), longitude NVARCHAR(50), speed NVARCHAR(50), course NVARCHAR(50), valid NVARCHAR(10),
            [address] NVARCHAR(1000), [status] NVARCHAR(100), actualStatus NVARCHAR(100), currentStatus NVARCHAR(100),
            totalOdometer NVARCHAR(50), currentOdometer NVARCHAR(50),
            totalFuelConsumption NVARCHAR(50), currentFuelConsumption NVARCHAR(50), mileage NVARCHAR(50),
            sos NVARCHAR(10), alarms NVARCHAR(50), dtc NVARCHAR(50), score NVARCHAR(50),
            alarmText NVARCHAR(MAX) '$.alarm',           alarmJson NVARCHAR(MAX) '$.alarm' AS JSON,
            otherText NVARCHAR(MAX) '$.otherAttributes', otherJson NVARCHAR(MAX) '$.otherAttributes' AS JSON
        ) j;
        SET @Received = @@ROWCOUNT;

        DELETE FROM #Raw WHERE VehicleId IS NULL OR DataTime IS NULL;
        SET @Usable = @Received - @@ROWCOUNT;

        /* One row per vehicle + time, then the newest row per vehicle */
        SELECT * INTO #Src
        FROM (SELECT r.*,
                     DupNo  = ROW_NUMBER() OVER (PARTITION BY VehicleId, DataTime ORDER BY (SELECT NULL))
              FROM #Raw r) x
        WHERE DupNo = 1;

        SELECT * INTO #Latest
        FROM (SELECT s.*, Rn = ROW_NUMBER() OVER (PARTITION BY VehicleId ORDER BY DataTime DESC) FROM #Src s) x
        WHERE Rn = 1;

        BEGIN TRAN;

        /* Only one sync at a time, so overlapping timers cannot collide */
        DECLARE @Lock INT;
        EXEC @Lock = sp_getapplock @Resource = 'FleetX_SaveLive', @LockMode = 'Exclusive', @LockTimeout = 30000;
        IF @Lock < 0 THROW 50003, 'Another FleetX sync is still running.', 1;

        /* Vehicle: missing API values never blank out what is already stored */
        UPDATE v SET VehicleNumber = COALESCE(s.VehicleNumber, v.VehicleNumber),
                     LicensePlate  = COALESCE(s.LicensePlate, v.LicensePlate),
                     VehicleName   = COALESCE(s.VehicleName, v.VehicleName),
                     AccountId     = COALESCE(s.AccountId, v.AccountId),
                     GroupId       = COALESCE(s.GroupId, v.GroupId),
                     FuelType      = COALESCE(s.FuelType, v.FuelType),
                     ModifiedOn    = @Now
        FROM dbo.Machiney_FleetX_Vehicle v JOIN #Latest s ON s.VehicleId = v.VehicleId;

        INSERT dbo.Machiney_FleetX_Vehicle (VehicleId, VehicleNumber, LicensePlate, VehicleName, AccountId, GroupId, FuelType)
        SELECT VehicleId, VehicleNumber, LicensePlate, VehicleName, AccountId, GroupId, FuelType
        FROM #Latest s
        WHERE NOT EXISTS (SELECT 1 FROM dbo.Machiney_FleetX_Vehicle v WHERE v.VehicleId = s.VehicleId);

        /* Driver */
        SELECT DriverId, DriverName = MAX(DriverName) INTO #Driver
        FROM #Src WHERE DriverId IS NOT NULL GROUP BY DriverId;

        UPDATE d SET DriverName = s.DriverName, ModifiedOn = @Now
        FROM dbo.Machiney_FleetX_Driver d JOIN #Driver s ON s.DriverId = d.DriverId
        WHERE s.DriverName IS NOT NULL AND (d.DriverName IS NULL OR d.DriverName <> s.DriverName);

        INSERT dbo.Machiney_FleetX_Driver (DriverId, DriverName)
        SELECT DriverId, DriverName FROM #Driver s
        WHERE NOT EXISTS (SELECT 1 FROM dbo.Machiney_FleetX_Driver d WHERE d.DriverId = s.DriverId);

        /* Device: match on install date; if not sent, use the latest installation */
        SELECT s.*, m.DeviceKey INTO #Device
        FROM #Latest s
        OUTER APPLY (SELECT TOP (1) d.DeviceKey FROM dbo.Machiney_FleetX_Device d
                     WHERE d.VehicleId = s.VehicleId AND d.DeviceId = s.DeviceId
                       AND (s.InstallDate IS NULL OR d.DeviceInstallDate = s.InstallDate OR d.DeviceInstallDate IS NULL)
                     ORDER BY d.DeviceInstallDate DESC) m
        WHERE s.DeviceId IS NOT NULL;

        UPDATE d SET LastDeviceId      = COALESCE(s.LastDeviceId, d.LastDeviceId),
                     DeviceType        = COALESCE(s.DeviceType, d.DeviceType),
                     DeviceInstallDate = COALESCE(s.InstallDate, d.DeviceInstallDate),
                     DeviceRemovedDate = COALESCE(s.RemovedDate, d.DeviceRemovedDate),
                     HasTempSensor     = COALESCE(s.TempSensor, d.HasTempSensor),
                     HasFuelSensor     = COALESCE(s.FuelSensor, d.HasFuelSensor),
                     HasDoorSensor     = COALESCE(s.DoorSensor, d.HasDoorSensor),
                     HasImmobiliser    = COALESCE(s.Immobiliser, d.HasImmobiliser),
                     AccCable          = COALESCE(s.AccCable, d.AccCable),
                     YCable            = COALESCE(s.YCable, d.YCable),
                     ExtensionCable    = COALESCE(s.ExtCable, d.ExtensionCable),
                     ModifiedOn        = @Now
        FROM dbo.Machiney_FleetX_Device d JOIN #Device s ON s.DeviceKey = d.DeviceKey;

        INSERT dbo.Machiney_FleetX_Device (VehicleId, DeviceId, LastDeviceId, DeviceType, DeviceInstallDate, DeviceRemovedDate,
                                  HasTempSensor, HasFuelSensor, HasDoorSensor, HasImmobiliser, AccCable, YCable, ExtensionCable)
        SELECT VehicleId, DeviceId, LastDeviceId, DeviceType, InstallDate, RemovedDate,
               TempSensor, FuelSensor, DoorSensor, Immobiliser, AccCable, YCable, ExtCable
        FROM #Device WHERE DeviceKey IS NULL;

        /* Live: an older reading never overwrites a newer one */
        UPDATE l SET DriverId = s.DriverId, DataTime = s.DataTime, LastStatusTime = s.LastStatusTime, LastAccOn = s.LastAccOn,
                     Latitude = s.Latitude, Longitude = s.Longitude, Speed = s.Speed, Course = s.Course,
                     IsGpsValid = s.IsGpsValid, [Address] = s.[Address], [Status] = s.[Status],
                     ActualStatus = s.ActualStatus, CurrentStatus = s.CurrentStatus,
                     TotalOdometer = s.TotalOdometer, CurrentOdometer = s.CurrentOdometer,
                     TotalFuelConsumption = s.TotalFuel, CurrentFuelConsumption = s.CurrentFuel, Mileage = s.Mileage,
                     Sos = s.Sos, AlarmCount = s.AlarmCount, ActiveAlarms = s.ActiveAlarms, DtcCount = s.DtcCount,
                     Score = s.Score, OtherAttributes = s.OtherAttributes, SyncedOn = @Now
        FROM dbo.Machiney_FleetX_LiveStatus l JOIN #Latest s ON s.VehicleId = l.VehicleId
        WHERE s.DataTime >= l.DataTime;

        INSERT dbo.Machiney_FleetX_LiveStatus (VehicleId, DriverId, DataTime, LastStatusTime, LastAccOn, Latitude, Longitude, Speed, Course,
               IsGpsValid, [Address], [Status], ActualStatus, CurrentStatus, TotalOdometer, CurrentOdometer,
               TotalFuelConsumption, CurrentFuelConsumption, Mileage, Sos, AlarmCount, ActiveAlarms, DtcCount, Score, OtherAttributes)
        SELECT VehicleId, DriverId, DataTime, LastStatusTime, LastAccOn, Latitude, Longitude, Speed, Course,
               IsGpsValid, [Address], [Status], ActualStatus, CurrentStatus, TotalOdometer, CurrentOdometer,
               TotalFuel, CurrentFuel, Mileage, Sos, AlarmCount, ActiveAlarms, DtcCount, Score, OtherAttributes
        FROM #Latest s
        WHERE NOT EXISTS (SELECT 1 FROM dbo.Machiney_FleetX_LiveStatus l WHERE l.VehicleId = s.VehicleId);

        /* History */
        INSERT dbo.Machiney_FleetX_TrackingLog (VehicleId, DataTime, DriverId, Latitude, Longitude, Speed, Course, IsGpsValid,
               [Address], [Status], CurrentStatus, TotalOdometer, TotalFuelConsumption, Sos, AlarmCount, DtcCount)
        SELECT VehicleId, DataTime, DriverId, Latitude, Longitude, Speed, Course, IsGpsValid,
               [Address], [Status], CurrentStatus, TotalOdometer, TotalFuel, Sos, AlarmCount, DtcCount
        FROM #Src s
        WHERE NOT EXISTS (SELECT 1 FROM dbo.Machiney_FleetX_TrackingLog t WHERE t.VehicleId = s.VehicleId AND t.DataTime = s.DataTime);

        SET @HistoryInserted = @@ROWCOUNT;

        INSERT dbo.Machiney_FleetX_ApiLog (ApiName, ResponseJson, RowsReceived, RowsSkipped, IsSuccess)
        VALUES ('Live', @Json, @Received, @Received - @Usable, 1);
        DECLARE @ApiLogId BIGINT = CONVERT(BIGINT, SCOPE_IDENTITY());
        COMMIT;

        SELECT CONVERT(VARCHAR(20), @ApiLogId) AS apiLogId, @Received AS rowsReceived,
               @Received - @Usable AS rowsSkipped, @HistoryInserted AS historyRowsInserted;
    END TRY
    BEGIN CATCH
        IF XACT_STATE() <> 0 ROLLBACK;
        INSERT dbo.Machiney_FleetX_ApiLog (ApiName, ResponseJson, IsSuccess, ErrorMessage)
        VALUES ('Live', @Json, 0, ERROR_MESSAGE());
        THROW;
    END CATCH
END
GO


/* =====================================================================
   Link to your ERP equipment table: set the real table/column names (and
   match the EquipmentID data type), then run once.

   ALTER TABLE dbo.Machiney_FleetX_Vehicle ADD CONSTRAINT FK_FleetX_Vehicle_Equipment
       FOREIGN KEY (EquipmentID) REFERENCES Machiney_YourEquipmentTable (EquipmentID);

   -- Match on registration number, ignoring spaces and dashes
   UPDATE v SET EquipmentID = e.EquipmentID
   FROM dbo.Machiney_FleetX_Vehicle v
   JOIN Machiney_YourEquipmentTable e
     ON REPLACE(REPLACE(e.RegistrationNo,' ',''),'-','') = REPLACE(REPLACE(v.VehicleNumber,' ',''),'-','')
   WHERE v.EquipmentID IS NULL;
   ===================================================================== */
