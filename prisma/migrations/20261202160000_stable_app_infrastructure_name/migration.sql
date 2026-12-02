ALTER TABLE "AppRequest" ADD COLUMN "infrastructureName" TEXT;
UPDATE "AppRequest" SET "infrastructureName" = "appName";
ALTER TABLE "AppRequest" ALTER COLUMN "infrastructureName" SET NOT NULL;

-- Initialize all creation paths, including workers running the older Prisma client.
-- Keep legacy duplicate display labels usable until a user changes the name.
CREATE FUNCTION "protect_app_naming"() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  claimed_name TEXT;
BEGIN
  IF TG_OP = 'INSERT' THEN
    NEW."infrastructureName" := COALESCE(NULLIF(NEW."infrastructureName", ''), NEW."appName");
    -- Existing imports intentionally allow duplicate labels and may create their
    -- repository before inserting a record. Preserve that creation contract.
    -- Generated apps already claim a key; rename updates claim one below.
    IF NEW."appNameKey" IS NULL THEN
      RETURN NEW;
    END IF;
  ELSIF NEW."infrastructureName" IS DISTINCT FROM OLD."infrastructureName" THEN
    RAISE EXCEPTION 'App infrastructure identity is immutable';
  END IF;

  IF TG_OP = 'INSERT' OR NEW."appName" IS DISTINCT FROM OLD."appName" THEN
    claimed_name := lower(btrim(NEW."appName"));
    -- Check legacy unkeyed labels and serialize concurrent rename/keyed claims.
    PERFORM pg_advisory_xact_lock(hashtextextended('app-display-name:' || claimed_name, 0));
    IF EXISTS (
      SELECT 1 FROM "AppRequest"
      WHERE "id" <> NEW."id" AND lower(btrim("appName")) = claimed_name
    ) THEN
      RAISE EXCEPTION 'App display name is already in use'
        USING ERRCODE = '23505', CONSTRAINT = 'AppRequest_appNameKey_key';
    END IF;
    NEW."appNameKey" := claimed_name;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER "protect_app_naming" BEFORE INSERT OR UPDATE ON "AppRequest"
FOR EACH ROW EXECUTE FUNCTION "protect_app_naming"();
