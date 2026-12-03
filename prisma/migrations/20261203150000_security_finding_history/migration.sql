BEGIN;

ALTER TABLE "AppDependencyReview" ADD COLUMN "lastFindingAt" TIMESTAMP(3);
ALTER TABLE "NightlyRepositoryScan" ADD COLUMN "lastFindingAt" TIMESTAMP(3);
ALTER TABLE "AppSecurityReview" ADD COLUMN "findingHistory" JSONB;

-- Use receipt time, in UTC. Older JSON may contain invalid dates or optional fields.
CREATE FUNCTION security_review_time(value text) RETURNS timestamp LANGUAGE plpgsql STABLE STRICT AS $$
BEGIN
  IF value !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}T([01][0-9]|2[0-3]):[0-5][0-9](:[0-5][0-9]([.][0-9]+)?)?(Z|[+-][0-9]{2}:?[0-9]{2})$' THEN
    RETURN NULL;
  END IF;
  RETURN regexp_replace(value, '([.][0-9]{3})[0-9]+', '\1')::timestamptz AT TIME ZONE 'UTC';
EXCEPTION WHEN data_exception THEN
  RETURN NULL;
END;
$$;

-- Only an identified alert or source warning supplies a positive observation.
CREATE FUNCTION security_review_positive_time(receipt jsonb, field text) RETURNS timestamp LANGUAGE sql STABLE STRICT AS $$
  SELECT CASE WHEN jsonb_typeof(receipt->field) = 'array' AND CASE field
    WHEN 'alerts' THEN receipt->field @? 'strict $[*] ? (
      @.type() == "object" && @.number.type() == "number" && @.number > 0 && @.number.floor() == @.number &&
      @.package.type() == "string" && @.package != "" && @.advisory.type() == "string" && @.advisory != "" &&
      @.manifest.type() == "string" && @.manifest != "" && @.severity.type() == "string" && @.severity != "")'
    WHEN 'findings' THEN receipt->field @? 'strict $[*] ? (
      @.type() == "object" && @.line.type() == "number" && @.line > 0 && @.line.floor() == @.line &&
      @.file.type() == "string" && @.file != "" && @.rule.type() == "string" && @.rule != "" &&
      @.severity.type() == "string" && @.severity != "")'
  END THEN security_review_time(receipt->>'checkedAt') END
$$;

CREATE FUNCTION track_dependency_findings() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  NEW."lastFindingAt" := security_review_positive_time(NEW.dependency, 'alerts');
  IF TG_OP = 'UPDATE' AND OLD."appRequestId" = NEW."appRequestId" AND lower(OLD.repository) = lower(NEW.repository) THEN
    -- Concurrent refreshes serialize on the cache row. Keep older positives as history
    -- even if a newer alert set already won. An equal-time clean result cannot clear alerts.
    IF OLD."checkedAt" > NEW."checkedAt" OR (OLD."checkedAt" = NEW."checkedAt"
        AND NEW."lastFindingAt" IS NULL AND security_review_positive_time(OLD.dependency, 'alerts') IS NOT NULL) THEN
      NEW."checkedAt" := OLD."checkedAt";
      NEW.dependency := OLD.dependency;
    END IF;
    NEW."lastFindingAt" := greatest(OLD."lastFindingAt", NEW."lastFindingAt");
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION track_nightly_findings() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  partial_scan jsonb := NEW.source->'partialScan';
BEGIN
  NEW."lastFindingAt" := greatest(
    -- The initial nightly migration also copied deployed scans without a main revision.
    CASE WHEN NEW.source->>'mainRevision' = NEW."successfulSha" AND NEW."successfulSha" ~ '^[a-f0-9]{40}$'
      THEN security_review_positive_time(NEW.source, 'findings') END,
    CASE WHEN partial_scan->>'mainRevision' ~ '^[a-f0-9]{40}$' AND partial_scan->'complete' = 'false'::jsonb
      THEN security_review_positive_time(partial_scan, 'findings') END
  );
  IF TG_OP = 'UPDATE' AND lower(NEW.repository) = lower(OLD.repository) THEN
    NEW."lastFindingAt" := greatest(OLD."lastFindingAt", NEW."lastFindingAt");
  END IF;
  RETURN NEW;
END;
$$;

CREATE FUNCTION security_review_pilot_history(prior jsonb, receipt jsonb) RETURNS jsonb LANGUAGE sql STABLE AS $$
  WITH observations AS (
    SELECT entry, security_review_time(entry->>'lastFoundAt') AS found_at
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(prior->'checks') = 'array' THEN prior->'checks' END) AS entry
    UNION ALL
    SELECT entry, security_review_time(entry->>'checkedAt') AS found_at
    FROM jsonb_array_elements(CASE WHEN jsonb_typeof(receipt->'checks') = 'array' THEN receipt->'checks' END) AS entry
    WHERE entry->>'outcome' = 'finding'
  ), last_check AS (
    SELECT entry->>'rule' AS rule, entry->>'component' AS component, max(found_at) AS found_at
    FROM observations
    WHERE found_at IS NOT NULL AND jsonb_typeof(entry->'rule') = 'string' AND entry->>'rule' <> ''
      AND jsonb_typeof(entry->'component') = 'string' AND entry->>'component' <> ''
    GROUP BY 1, 2
  ), last_source AS (
    SELECT max(security_review_positive_time(scan, 'findings')) AS found_at
    FROM (VALUES (receipt->'source'), (receipt->'deployedSource')) AS scans(scan)
    WHERE jsonb_typeof(receipt->'revision') = 'string' AND receipt->>'revision' <> ''
      AND (NOT scan ? 'mainRevision' OR scan->'mainRevision' = receipt->'revision')
  )
  SELECT nullif(jsonb_strip_nulls(jsonb_build_object(
    'dependency', to_char(greatest(security_review_time(prior->>'dependency'),
      security_review_positive_time(receipt->'dependency', 'alerts')), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'deployedSource', to_char(greatest(security_review_time(prior->>'deployedSource'),
      (SELECT found_at FROM last_source)), 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
    'checks', (SELECT jsonb_agg(jsonb_build_object('rule', rule, 'component', component,
      'lastFoundAt', to_char(found_at, 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"')) ORDER BY rule, component) FROM last_check)
  )), '{}'::jsonb)
$$;

CREATE FUNCTION track_pilot_findings() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  same_repository boolean := TG_OP = 'UPDATE' AND NEW."appRequestId" = OLD."appRequestId"
    AND lower(NEW."repositoryUrl") = lower(OLD."repositoryUrl");
BEGIN
  NEW."findingHistory" := security_review_pilot_history(CASE WHEN same_repository THEN OLD."findingHistory" END, NEW.results);
  IF same_repository AND NEW."checkedAt" < OLD."checkedAt" THEN
    NEW."checkedAt" := OLD."checkedAt";
    NEW.results := OLD.results;
  END IF;
  RETURN NEW;
END;
$$;

CREATE TRIGGER track_dependency_findings BEFORE INSERT OR UPDATE ON "AppDependencyReview"
  FOR EACH ROW EXECUTE FUNCTION track_dependency_findings();
CREATE TRIGGER track_nightly_findings BEFORE INSERT OR UPDATE OF repository, source, "successfulSha", "lastFindingAt" ON "NightlyRepositoryScan"
  FOR EACH ROW EXECUTE FUNCTION track_nightly_findings();
CREATE TRIGGER track_pilot_findings BEFORE INSERT OR UPDATE ON "AppSecurityReview"
  FOR EACH ROW EXECUTE FUNCTION track_pilot_findings();

-- The current snapshots are the earliest recoverable evidence. Clean or unreadable
-- historical rows keep NULL. Backfill through the same logic that maintains new writes.
UPDATE "AppDependencyReview" SET dependency = dependency WHERE dependency->'alerts' <> '[]'::jsonb;
UPDATE "NightlyRepositoryScan" SET source = source
  WHERE source->'findings' <> '[]'::jsonb OR source->'partialScan'->'findings' <> '[]'::jsonb;
UPDATE "AppSecurityReview" SET results = results;

COMMIT;
