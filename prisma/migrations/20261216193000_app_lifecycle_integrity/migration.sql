-- Keep legacy names unchanged, even when a legacy app hasn't finished provisioning.
ALTER TABLE "AppRequest"
  ADD COLUMN "azureNameSuffix" TEXT,
  ADD COLUMN "setupRepairToken" TEXT,
  ADD COLUMN "setupRepairStartedAt" TIMESTAMP(3),
  ADD COLUMN "dependabotChecks" JSONB,
  ADD COLUMN "portalCreationOperationId" TEXT;
ALTER TABLE "AppRequest" ALTER COLUMN "azureNameSuffix" SET DEFAULT substr(md5(gen_random_uuid()::text), 1, 14);
CREATE UNIQUE INDEX "AppRequest_azureNameSuffix_key" ON "AppRequest"("azureNameSuffix");
CREATE UNIQUE INDEX "AppRequest_portalCreationOperationId_key" ON "AppRequest"("portalCreationOperationId");
CREATE FUNCTION protect_azure_suffix() RETURNS TRIGGER LANGUAGE plpgsql AS $$
BEGIN
  IF NEW."azureNameSuffix" IS DISTINCT FROM OLD."azureNameSuffix" THEN
    RAISE EXCEPTION 'Azure resource suffix is immutable';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER protect_azure_suffix BEFORE UPDATE OF "azureNameSuffix" ON "AppRequest"
  FOR EACH ROW EXECUTE FUNCTION protect_azure_suffix();

ALTER TABLE "RepositoryAccessGrant" ADD COLUMN "revocationRequestedAt" TIMESTAMP(3);
ALTER TABLE "PublishAttempt"
  ADD COLUMN "portalOperationId" TEXT,
  ADD COLUMN "dispatchCheckoutRef" TEXT,
  ADD COLUMN "notificationOutcome" "PublishAttemptStatus",
  ADD COLUMN "dispatchReviewAt" TIMESTAMP(3);
CREATE UNIQUE INDEX "PublishAttempt_portalOperationId_key" ON "PublishAttempt"("portalOperationId");
