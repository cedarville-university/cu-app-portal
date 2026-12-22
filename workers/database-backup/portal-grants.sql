-- Apply as a portal database administrator after the phase-one migration.
-- Assign this group only to the dedicated worker login for the portal database.
BEGIN;
DO $$
BEGIN
  IF NOT EXISTS (SELECT FROM pg_roles WHERE rolname='cu_backup_operations') THEN
    CREATE ROLE cu_backup_operations NOLOGIN;
  END IF;
END $$;
GRANT USAGE ON SCHEMA public TO cu_backup_operations;
GRANT SELECT, INSERT, UPDATE ON "DatabaseBackupSchedule","DatabaseBackup" TO cu_backup_operations;
GRANT SELECT, INSERT ON "DatabaseArchive" TO cu_backup_operations;
GRANT SELECT ("id","userId","azureDatabaseName","azurePostgresServer","azureResourceGroup",
              "publishStatus","submittedConfig","sourceOfTruth","templateId")
  ON "AppRequest" TO cu_backup_operations;
GRANT SELECT ("id","slug") ON "Template" TO cu_backup_operations;
GRANT SELECT ("id","entraOid","email") ON "User" TO cu_backup_operations;
GRANT SELECT ON "PortalAccessPolicy","PortalAllowedUser","PortalAllowedGroup" TO cu_backup_operations;
COMMIT;
