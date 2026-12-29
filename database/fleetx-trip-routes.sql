/* One deduplicated playback snapshot per vehicle/IST day. Rerunnable. */
IF OBJECT_ID('dbo.Machiney_FleetX_TripRouteDay','U') IS NULL
BEGIN
  CREATE TABLE dbo.Machiney_FleetX_TripRouteDay (
    VehicleId bigint NOT NULL,
    RouteDay date NOT NULL,
    PointsJson nvarchar(max) NOT NULL,
    PointCount int NOT NULL,
    SavedAtUtc datetime2(3) NOT NULL,
    CONSTRAINT PK_FleetXTripRouteDay PRIMARY KEY (VehicleId,RouteDay),
    CONSTRAINT FK_FleetXTripRouteDay_Vehicle FOREIGN KEY (VehicleId) REFERENCES dbo.Machiney_FleetX_Vehicle(VehicleId),
    CONSTRAINT CK_FleetXTripRouteDay_Json CHECK(ISJSON(PointsJson)=1),
    CONSTRAINT CK_FleetXTripRouteDay_Count CHECK(PointCount>=0)
  );
END;
