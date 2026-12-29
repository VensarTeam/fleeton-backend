IF OBJECT_ID(N'dbo.Machiney_FleetX_AssetMapping', N'U') IS NULL
CREATE TABLE dbo.Machiney_FleetX_AssetMapping (
  VehicleId BIGINT NOT NULL,
  Accnt NVARCHAR(6) NOT NULL,
  Subcode INT NOT NULL,
  MjCode INT NOT NULL,
  CreatedBy NVARCHAR(6) NOT NULL,
  CreatedOn DATETIME2(3) NOT NULL DEFAULT (DATEADD(MINUTE,330,SYSUTCDATETIME())),
  CONSTRAINT PK_FleetX_AssetMapping PRIMARY KEY (VehicleId),
  CONSTRAINT UQ_FleetX_AssetMapping_Asset UNIQUE (Accnt,Subcode,MjCode),
  CONSTRAINT FK_FleetX_AssetMapping_Vehicle FOREIGN KEY (VehicleId) REFERENCES dbo.Machiney_FleetX_Vehicle(VehicleId)
);
