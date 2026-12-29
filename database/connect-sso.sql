-- Run once in Fleeton's SQL Server database before enabling Connect sign-in.
IF OBJECT_ID('App.FleetOnConnectIdentities', 'U') IS NULL
CREATE TABLE App.FleetOnConnectIdentities (
  ConnectUserID uniqueidentifier NOT NULL PRIMARY KEY,
  UserID varchar(6) NOT NULL UNIQUE
);
IF OBJECT_ID('App.FleetOnConnectFlows', 'U') IS NULL
CREATE TABLE App.FleetOnConnectFlows (
  TokenHash varchar(64) NOT NULL PRIMARY KEY,
  State varchar(43) NULL,
  Verifier varchar(43) NOT NULL,
  ExpiresAt datetime2 NOT NULL DEFAULT DATEADD(SECOND, 300, SYSUTCDATETIME()),
  ConnectUserID uniqueidentifier NULL,
  ProjectSessionID uniqueidentifier NULL,
  ParentExpiresAt datetime2 NULL
);
