/* =====================================================================
   FleetX GPS Tracking - MSSQL Table Design (Vensar ERP)
   Requires SQL Server 2016 SP1+ (compatibility level 130+, for OPENJSON)
   Safe to re-run: tables are created only if missing.

   All date/times are stored in IST. Epoch-ms values are converted by
   Machiney_fn_FleetX_EpochToIST. Units not stated by FleetX are left as received.

   1 FleetX_Vehicle      vehicle master, links to ERP equipment
   2 FleetX_Driver       driver master
   3 FleetX_Device       device installation history, sensors and wiring
   4 FleetX_LiveStatus   latest position/status, ONE row per vehicle
   5 FleetX_TrackingLog  every reading received (history)
   6 FleetX_Trip         trip start/end, distance, duration
   7 FleetX_Alarm        alarm events
   8 FleetX_Utilization  daily fleet utilization %
   9 FleetX_ApiLog       raw API responses and errors
   ===================================================================== */
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
GO

/* ---------- 1. Vehicle master ---------- */
IF OBJECT_ID(N'dbo.Machiney_FleetX_Vehicle', N'U') IS NULL
CREATE TABLE dbo.Machiney_FleetX_Vehicle
(
    VehicleId      BIGINT        NOT NULL,   -- vehicleId (FleetX's own ID)
    VehicleNumber  NVARCHAR(30)  NULL,       -- vehicleNumber
    LicensePlate   NVARCHAR(30)  NULL,       -- licensePlate
    VehicleName    NVARCHAR(100) NULL,       -- vehicleName
    AccountId      BIGINT        NULL,       -- accountId
    GroupId        BIGINT        NULL,       -- groupId
    FuelType       NVARCHAR(20)  NULL,       -- fuelType
    EquipmentID    INT           NULL,       -- ERP equipment (see FK at the end)
    IsActive       BIT           NOT NULL CONSTRAINT DF_FleetX_Vehicle_IsActive DEFAULT (1),
    CreatedOn      DATETIME2(3)  NOT NULL CONSTRAINT DF_FleetX_Vehicle_CreatedOn DEFAULT (DATEADD(MINUTE,330,SYSUTCDATETIME())),
    ModifiedOn     DATETIME2(3)  NULL,
    CONSTRAINT PK_FleetX_Vehicle PRIMARY KEY CLUSTERED (VehicleId),
    INDEX IX_FleetX_Vehicle_Number (VehicleNumber),
    INDEX IX_FleetX_Vehicle_Equipment (EquipmentID)
);
GO

/* ---------- 2. Driver master ---------- */
IF OBJECT_ID(N'dbo.Machiney_FleetX_Driver', N'U') IS NULL
CREATE TABLE dbo.Machiney_FleetX_Driver
(
    DriverId    BIGINT        NOT NULL,      -- driverId (0 = unassigned, stored as NULL elsewhere)
    DriverName  NVARCHAR(150) NULL,          -- driverName
    CreatedOn   DATETIME2(3)  NOT NULL CONSTRAINT DF_FleetX_Driver_CreatedOn DEFAULT (DATEADD(MINUTE,330,SYSUTCDATETIME())),
    ModifiedOn  DATETIME2(3)  NULL,
    CONSTRAINT PK_FleetX_Driver PRIMARY KEY CLUSTERED (DriverId)
);
GO

/* ---------- 3. Device installations ----------
   deviceId is "accountId-vehicleNumber", so a replacement unit can carry the
   same deviceId. Install date is therefore part of the unique key.          */
IF OBJECT_ID(N'dbo.Machiney_FleetX_Device', N'U') IS NULL
CREATE TABLE dbo.Machiney_FleetX_Device
(
    DeviceKey          INT IDENTITY(1,1) NOT NULL,
    VehicleId          BIGINT        NOT NULL,
    DeviceId           NVARCHAR(60)  NOT NULL,  -- deviceId
    LastDeviceId       NVARCHAR(60)  NULL,      -- lastDeviceId
    DeviceType         NVARCHAR(30)  NULL,      -- type
    DeviceInstallDate  DATETIME2(3)  NULL,      -- deviceInstallDate
    DeviceRemovedDate  DATETIME2(3)  NULL,      -- deviceRemovedDate (can be EARLIER than install)
    HasTempSensor      BIT           NULL,      -- tempSensor
    HasFuelSensor      BIT           NULL,      -- fuelSensor
    HasDoorSensor      BIT           NULL,      -- doorSensor
    HasImmobiliser     BIT           NULL,      -- immobiliser
    AccCable           BIT           NULL,      -- accCable
    YCable             BIT           NULL,      -- ycable
    ExtensionCable     BIT           NULL,      -- extensionCable
    CreatedOn          DATETIME2(3)  NOT NULL CONSTRAINT DF_FleetX_Device_CreatedOn DEFAULT (DATEADD(MINUTE,330,SYSUTCDATETIME())),
    ModifiedOn         DATETIME2(3)  NULL,
    CONSTRAINT PK_FleetX_Device PRIMARY KEY CLUSTERED (DeviceKey),
    CONSTRAINT UQ_FleetX_Device UNIQUE (VehicleId, DeviceId, DeviceInstallDate),
    CONSTRAINT FK_FleetX_Device_Vehicle FOREIGN KEY (VehicleId) REFERENCES dbo.Machiney_FleetX_Vehicle (VehicleId)
);
GO

/* ---------- 4. Live status: one row per vehicle ---------- */
IF OBJECT_ID(N'dbo.Machiney_FleetX_LiveStatus', N'U') IS NULL
CREATE TABLE dbo.Machiney_FleetX_LiveStatus
(
    VehicleId               BIGINT        NOT NULL,
    DriverId                BIGINT        NULL,
    DataTime                DATETIME2(3)  NOT NULL, -- lastUpdatedAt, else timeStamp
    LastStatusTime          DATETIME2(3)  NULL,     -- lastStatusTime
    LastAccOn               DATETIME2(3)  NULL,     -- lastAccOn
    Latitude                DECIMAL(10,7) NULL,
    Longitude               DECIMAL(10,7) NULL,
    Speed                   DECIMAL(7,2)  NULL,
    Course                  DECIMAL(5,2)  NULL,
    IsGpsValid              BIT           NULL,     -- valid
    Address                 NVARCHAR(500) NULL,
    Status                  NVARCHAR(50)  NULL,     -- "Ignition Off"
    ActualStatus            NVARCHAR(50)  NULL,     -- "Ignition On"
    CurrentStatus           NVARCHAR(30)  NULL,     -- RUNNING / IDLE / PARKED
    TotalOdometer           DECIMAL(18,3) NULL,
    CurrentOdometer         DECIMAL(18,3) NULL,
    TotalFuelConsumption    DECIMAL(18,3) NULL,
    CurrentFuelConsumption  DECIMAL(18,3) NULL,
    Mileage                 DECIMAL(10,3) NULL,
    Sos                     BIT           NULL,
    AlarmCount              INT           NULL,     -- alarms
    ActiveAlarms            NVARCHAR(MAX) NULL,     -- alarm (list)
    DtcCount                INT           NULL,     -- dtc
    Score                   DECIMAL(6,2)  NULL,
    OtherAttributes         NVARCHAR(MAX) NULL,     -- otherAttributes (raw JSON)
    SyncedOn                DATETIME2(3)  NOT NULL CONSTRAINT DF_FleetX_Live_SyncedOn DEFAULT (DATEADD(MINUTE,330,SYSUTCDATETIME())),
    CONSTRAINT PK_FleetX_LiveStatus PRIMARY KEY CLUSTERED (VehicleId),
    CONSTRAINT FK_FleetX_Live_Vehicle FOREIGN KEY (VehicleId) REFERENCES dbo.Machiney_FleetX_Vehicle (VehicleId),
    CONSTRAINT FK_FleetX_Live_Driver  FOREIGN KEY (DriverId)  REFERENCES dbo.Machiney_FleetX_Driver (DriverId),
    INDEX IX_FleetX_Live_CurrentStatus (CurrentStatus)
);
GO

/* ---------- 5. Tracking history (the large table) ----------
   Clustered on vehicle + time: fast route playback, and blocks duplicates. */
IF OBJECT_ID(N'dbo.Machiney_FleetX_TrackingLog', N'U') IS NULL
CREATE TABLE dbo.Machiney_FleetX_TrackingLog
(
    VehicleId             BIGINT        NOT NULL,
    DataTime              DATETIME2(3)  NOT NULL,
    DriverId              BIGINT        NULL,
    Latitude              DECIMAL(10,7) NULL,
    Longitude             DECIMAL(10,7) NULL,
    Speed                 DECIMAL(7,2)  NULL,
    Course                DECIMAL(5,2)  NULL,
    IsGpsValid            BIT           NULL,
    Address               NVARCHAR(500) NULL,
    Status                NVARCHAR(50)  NULL,
    CurrentStatus         NVARCHAR(30)  NULL,
    TotalOdometer         DECIMAL(18,3) NULL,
    TotalFuelConsumption  DECIMAL(18,3) NULL,
    Sos                   BIT           NULL,
    AlarmCount            INT           NULL,
    DtcCount              INT           NULL,
    CONSTRAINT PK_FleetX_TrackingLog PRIMARY KEY CLUSTERED (VehicleId, DataTime) WITH (DATA_COMPRESSION = PAGE),
    CONSTRAINT FK_FleetX_Log_Vehicle FOREIGN KEY (VehicleId) REFERENCES dbo.Machiney_FleetX_Vehicle (VehicleId),
    CONSTRAINT FK_FleetX_Log_Driver  FOREIGN KEY (DriverId)  REFERENCES dbo.Machiney_FleetX_Driver (DriverId),
    INDEX IX_FleetX_Log_DataTime (DataTime)          -- date-wise reports and purging
);
GO

/* ---------- 6. Trips ---------- */
IF OBJECT_ID(N'dbo.Machiney_FleetX_Trip', N'U') IS NULL
CREATE TABLE dbo.Machiney_FleetX_Trip
(
    TripId            BIGINT IDENTITY(1,1) NOT NULL,
    VehicleId         BIGINT        NOT NULL,
    DriverId          BIGINT        NULL,
    TripTime          DATETIME2(3)  NOT NULL,       -- timeStamp
    StartLatitude     DECIMAL(10,7) NULL,           -- sLat
    StartLongitude    DECIMAL(10,7) NULL,           -- sLon
    EndLatitude       DECIMAL(10,7) NULL,           -- eLat
    EndLongitude      DECIMAL(10,7) NULL,           -- eLon
    Distance          DECIMAL(18,3) NULL,           -- distance
    DurationMs        BIGINT        NULL,           -- duration (ms)
    DurationEngineOn  BIGINT        NULL,           -- durationEngineOn (unit not stated)
    CreatedOn         DATETIME2(3)  NOT NULL CONSTRAINT DF_FleetX_Trip_CreatedOn DEFAULT (DATEADD(MINUTE,330,SYSUTCDATETIME())),
    CONSTRAINT PK_FleetX_Trip PRIMARY KEY CLUSTERED (TripId),
    CONSTRAINT UQ_FleetX_Trip UNIQUE (VehicleId, TripTime),
    CONSTRAINT FK_FleetX_Trip_Vehicle FOREIGN KEY (VehicleId) REFERENCES dbo.Machiney_FleetX_Vehicle (VehicleId),
    CONSTRAINT FK_FleetX_Trip_Driver  FOREIGN KEY (DriverId)  REFERENCES dbo.Machiney_FleetX_Driver (DriverId)
);
GO

/* ---------- 7. Alarm events ---------- */
IF OBJECT_ID(N'dbo.Machiney_FleetX_Alarm', N'U') IS NULL
CREATE TABLE dbo.Machiney_FleetX_Alarm
(
    AlarmId     BIGINT IDENTITY(1,1) NOT NULL,
    VehicleId   BIGINT        NOT NULL,
    DriverId    BIGINT        NULL,
    AlarmType   NVARCHAR(100) NOT NULL,             -- alarm / type
    AlarmTime   DATETIME2(3)  NOT NULL,             -- timeStamp
    DurationMs  BIGINT        NULL,                 -- duration (ms)
    Latitude    DECIMAL(10,7) NULL,
    Longitude   DECIMAL(10,7) NULL,
    Speed       DECIMAL(7,2)  NULL,
    Address     NVARCHAR(500) NULL,
    CreatedOn   DATETIME2(3)  NOT NULL CONSTRAINT DF_FleetX_Alarm_CreatedOn DEFAULT (DATEADD(MINUTE,330,SYSUTCDATETIME())),
    CONSTRAINT PK_FleetX_Alarm PRIMARY KEY CLUSTERED (AlarmId),
    CONSTRAINT UQ_FleetX_Alarm UNIQUE (VehicleId, AlarmTime, AlarmType),
    CONSTRAINT FK_FleetX_Alarm_Vehicle FOREIGN KEY (VehicleId) REFERENCES dbo.Machiney_FleetX_Vehicle (VehicleId),
    CONSTRAINT FK_FleetX_Alarm_Driver  FOREIGN KEY (DriverId)  REFERENCES dbo.Machiney_FleetX_Driver (DriverId),
    INDEX IX_FleetX_Alarm_Time (AlarmTime)
);
GO

/* ---------- 8. Fleet utilization (fleet level, not vehicle level) ---------- */
IF OBJECT_ID(N'dbo.Machiney_FleetX_Utilization', N'U') IS NULL
CREATE TABLE dbo.Machiney_FleetX_Utilization
(
    AccountId       BIGINT       NOT NULL,
    GroupId         BIGINT       NOT NULL CONSTRAINT DF_FleetX_Util_Group DEFAULT (0), -- 0 = whole account
    SummaryDate     DATE         NOT NULL,
    UtilizationPct  DECIMAL(5,2) NULL,              -- utilization
    CONSTRAINT PK_FleetX_Utilization PRIMARY KEY CLUSTERED (AccountId, GroupId, SummaryDate)
);
GO

/* ---------- 9. API log ---------- */
IF OBJECT_ID(N'dbo.Machiney_FleetX_ApiLog', N'U') IS NULL
CREATE TABLE dbo.Machiney_FleetX_ApiLog
(
    ApiLogId       BIGINT IDENTITY(1,1) NOT NULL,
    ApiName        NVARCHAR(100)  NOT NULL,
    ReceivedOn     DATETIME2(3)   NOT NULL CONSTRAINT DF_FleetX_ApiLog_ReceivedOn DEFAULT (DATEADD(MINUTE,330,SYSUTCDATETIME())),
    ResponseJson   NVARCHAR(MAX)  NULL,
    RowsReceived   INT            NULL,
    RowsSkipped    INT            NULL,             -- no vehicleId or no usable time
    IsSuccess      BIT            NOT NULL,
    ErrorMessage   NVARCHAR(4000) NULL,
    CONSTRAINT PK_FleetX_ApiLog PRIMARY KEY CLUSTERED (ApiLogId),
    INDEX IX_FleetX_ApiLog_ReceivedOn (ReceivedOn)
);
GO
