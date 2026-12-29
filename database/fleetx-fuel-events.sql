IF OBJECT_ID('dbo.Machiney_FleetX_FuelEventDay','U') IS NULL
BEGIN
  CREATE TABLE dbo.Machiney_FleetX_FuelEventDay (
    VehicleId bigint NOT NULL, EventDay date NOT NULL,
    PayloadJson nvarchar(max) NOT NULL, SavedAtUtc datetime2(3) NOT NULL,
    CONSTRAINT PK_FleetXFuelEventDay PRIMARY KEY(VehicleId,EventDay),
    CONSTRAINT FK_FleetXFuelEventDay_Vehicle FOREIGN KEY(VehicleId) REFERENCES dbo.Machiney_FleetX_Vehicle(VehicleId),
    CONSTRAINT CK_FleetXFuelEventDay_Json CHECK(ISJSON(PayloadJson)=1)
  );
END;
