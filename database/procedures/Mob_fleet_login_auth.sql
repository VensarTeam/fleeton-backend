USE [VensarMA];
GO

SET ANSI_NULLS ON;
GO
SET QUOTED_IDENTIFIER ON;
GO

/*
    Procedure: dbo.Mob_fleet_login_auth
    Validate mobile/password and active status, then return profile and role.
    No device-based login restrictions.
    Updated: 22-12-2026
*/
CREATE OR ALTER PROCEDURE [dbo].[Mob_fleet_login_auth]
    @MobileNumber NVARCHAR(12),
    @Password VARCHAR(50)
AS
BEGIN
    SET NOCOUNT ON;
    SET XACT_ABORT ON;

    DECLARE @UserID VARCHAR(6), @EmpID VARCHAR(6),
            @Role VARCHAR(50), @RoleId INT;

    BEGIN TRY
        SELECT TOP (1) @UserID = U.UserID, @EmpID = U.EmpID
        FROM App.Users AS U
        WHERE U.UserMobile = @MobileNumber
          AND U.Pwd = @Password
          AND ISNULL(U.UserActive, 0) = 1;

        IF @UserID IS NULL
        BEGIN
            SELECT CAST(0 AS BIT) AS IsSuccess,
                   'Invalid mobile number or password.' AS Message,
                   NULL AS UserID, NULL AS EmpID, NULL AS UserName,
                   NULL AS RoleId, NULL AS Role, NULL AS UserMobile,
                   NULL AS UserOffMailId, NULL AS UserPersonalMailId,
                   NULL AS FaceIdData, NULL AS UserPhoto;
            RETURN;
        END;

        SELECT TOP (1) @Role = AR.RoleDescription, @RoleId = AR.RoleID
        FROM App.UserRoles AS UR
        INNER JOIN App.ApplicationRoles AS AR
            ON AR.AppID = UR.AppID AND AR.RoleID = UR.RoleID
        WHERE UR.UserID = @UserID
        ORDER BY UR.AppID, UR.RoleID;

        SELECT TOP (1) CAST(1 AS BIT) AS IsSuccess,
               'Login successful.' AS Message,
               U.UserID, U.EmpID,
               COALESCE(E.FirstName, U.UserName) AS UserName,
               @RoleId AS RoleId, @Role AS Role,
               U.UserMobile, U.UserOffMailId, U.UserPersonalMailId,
               U.UserFP AS FaceIdData, U.UserPhoto
        FROM App.Users AS U
        LEFT JOIN Payroll.Mast_Employees AS E ON U.EmpID = E.EmpId
        WHERE U.UserID = @UserID;
    END TRY
    BEGIN CATCH
        SELECT CAST(0 AS BIT) AS IsSuccess,
               'An error occurred during authentication.' AS Message,
               NULL AS UserID, NULL AS EmpID, NULL AS UserName,
               NULL AS RoleId, NULL AS Role, NULL AS UserMobile,
               NULL AS UserOffMailId, NULL AS UserPersonalMailId,
               NULL AS FaceIdData, NULL AS UserPhoto;
    END CATCH;
END;
GO
