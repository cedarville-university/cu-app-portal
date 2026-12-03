-- Run with psql -X -f on disposable PostgreSQL with the bundled dblink extension available.
-- Recreate the three real evidence tables in a fresh schema so both old receipts and new writes are exercised.
\set ON_ERROR_STOP on
SELECT format('finding_history_test_%s_%s', pg_backend_pid(), txid_current()) AS fixture_schema \gset
CREATE SCHEMA :"fixture_schema";
SET search_path TO :"fixture_schema", pg_catalog;
SET plpgsql.check_asserts = on;
CREATE TABLE "AppRequest" (id text PRIMARY KEY, "repositoryUrl" text, "userId" text);
\ir ../../prisma/migrations/20261124170000_app_security_review/migration.sql
\ir ../../prisma/migrations/20261125010000_nightly_repository_scan/migration.sql
\ir ../../prisma/migrations/20261125180000_app_dependency_review_cache/migration.sql

CREATE FUNCTION pg_temp.dependency(at_time text, positive boolean) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('checkedAt', at_time, 'alerts', CASE WHEN positive
    THEN '[{"number":4,"package":"example","advisory":"GHSA-test","manifest":"package.json","severity":"high"}]' ELSE '[]' END::jsonb)
$$;
CREATE FUNCTION pg_temp.source(at_time text, sha text, positive boolean, complete boolean DEFAULT true) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_strip_nulls(jsonb_build_object('checkedAt', at_time, 'mainRevision', sha, 'scannedFiles', 3, 'complete', complete,
    'findings', CASE WHEN positive THEN '[{"rule":"sample-rule","file":"src/sample.ts","line":3,"severity":"WARNING"}]' ELSE '[]' END::jsonb))
$$;
CREATE FUNCTION pg_temp.check_receipt(rule text, component text, outcome text, at_time text) RETURNS jsonb LANGUAGE sql AS $$
  SELECT jsonb_build_object('rule', rule, 'component', component, 'outcome', outcome, 'checkedAt', at_time)
$$;
INSERT INTO "AppRequest" VALUES ('app', 'https://github.com/example/app', 'owner'), ('other', 'https://github.com/example/app', 'other-owner');
INSERT INTO "AppDependencyReview" VALUES
  ('app', 'https://github.com/example/app', '2026-12-01 07:00:00', pg_temp.dependency('2026-12-01T02:00:00-05:00', true)),
  ('other', 'https://github.com/example/app', '2026-12-01 07:00:00', pg_temp.dependency('2026-12-01T07:00:00Z', false)),
  ('app', 'malformed', '2026-12-01 07:00:00', pg_temp.dependency('2026-02-31T07:00:00Z', true));
INSERT INTO "NightlyRepositoryScan" (repository, "successfulSha", source) VALUES
  ('both', repeat('a', 40), pg_temp.source('2026-12-01T07:00:00Z', repeat('a', 40), true)
    || jsonb_build_object('partialScan', pg_temp.source('2026-12-02T07:00:00Z', repeat('b', 40), true, false))),
  ('full-only', repeat('a', 40), pg_temp.source('2026-12-01T07:00:00Z', repeat('a', 40), true)
    || jsonb_build_object('partialScan', pg_temp.source('2026-12-02T07:00:00Z', repeat('b', 40), false, false))),
  ('legacy-deployed-copy', repeat('a', 40), pg_temp.source('2026-12-01T07:00:00Z', null, true));
INSERT INTO "AppSecurityReview" VALUES
  ('app', 'https://github.com/example/app', '2026-12-02 07:00:00', jsonb_build_object('revision', repeat('a', 40),
    'dependency', pg_temp.dependency('2026-12-01T07:00:00Z', true), 'source', pg_temp.source('2026-12-02T07:00:00Z', null, true),
    'checks', jsonb_build_array(pg_temp.check_receipt('login', 'web', 'finding', '2026-12-01T07:00:00Z'),
      pg_temp.check_receipt('login', 'api', 'finding', '2026-12-02T02:00:00-05:00'),
      pg_temp.check_receipt('login', 'web', 'finding', '2026-11-29T07:00:00Z'),
      pg_temp.check_receipt('login', 'job', 'pass', '2026-12-02T07:00:00Z')))),
  ('other', 'https://github.com/example/app', '2026-12-01 07:00:00',
    '{"dependency":{"checkedAt":"2026-12-01T07:00:00Z","alerts":{"oops":true}},"source":{"findings":[null]},"checks":"unknown"}');

\ir ../../prisma/migrations/20261203150000_security_finding_history/migration.sql

DO $$ BEGIN
  ASSERT security_review_time('2026-12-01T07:00Z') = timestamp '2026-12-01 07:00:00';
  ASSERT security_review_time('2026-12-01T07:00:00.9999999Z') = timestamp '2026-12-01 07:00:00.999';
  ASSERT security_review_time('2026-12-01T24:00:00Z') IS NULL;
  ASSERT security_review_positive_time('{"checkedAt":"2026-12-01T07:00:00Z",
    "findings":[[{"line":3,"file":"file","rule":"rule","severity":"warning"}],{"line":1.5,"file":"file","rule":"rule","severity":"warning"}]}', 'findings') IS NULL;
  ASSERT (SELECT "lastFindingAt" FROM "AppDependencyReview" WHERE "appRequestId"='app' AND repository LIKE 'https:%') = timestamp '2026-12-01 07:00:00';
  ASSERT (SELECT count(*) FROM "AppDependencyReview" WHERE "lastFindingAt" IS NOT NULL) = 1;
  ASSERT (SELECT "lastFindingAt" FROM "NightlyRepositoryScan" WHERE repository='both') = timestamp '2026-12-02 07:00:00';
  ASSERT (SELECT "lastFindingAt" FROM "NightlyRepositoryScan" WHERE repository='full-only') = timestamp '2026-12-01 07:00:00';
  ASSERT (SELECT "lastFindingAt" FROM "NightlyRepositoryScan" WHERE repository='legacy-deployed-copy') IS NULL;
  ASSERT (SELECT "findingHistory" FROM "AppSecurityReview" WHERE "appRequestId"='app') =
    '{"dependency":"2026-12-01T07:00:00.000Z","deployedSource":"2026-12-02T07:00:00.000Z","checks":[
       {"rule":"login","component":"api","lastFoundAt":"2026-12-02T07:00:00.000Z"},
       {"rule":"login","component":"web","lastFoundAt":"2026-12-01T07:00:00.000Z"}]}'::jsonb;
  ASSERT (SELECT "findingHistory" FROM "AppSecurityReview" WHERE "appRequestId"='other') IS NULL;
END $$;

INSERT INTO "AppRequest" VALUES ('new', 'https://github.com/example/new', 'owner');
INSERT INTO "AppDependencyReview" ("appRequestId",repository,"checkedAt",dependency) VALUES
  ('new','https://github.com/example/new','2026-12-03 07:00:00',pg_temp.dependency('2026-12-03T07:00:00Z', true));
INSERT INTO "AppSecurityReview" ("appRequestId","repositoryUrl","checkedAt",results) VALUES
  ('new','https://github.com/example/new','2026-12-03 07:00:00',jsonb_build_object('revision', repeat('a', 40),
    'source', pg_temp.source('2026-12-03T07:00:00Z', repeat('b', 40), true),
    'deployedSource', pg_temp.source('2026-12-01T07:00:00Z', repeat('a', 40), true)));
DO $$ BEGIN
  ASSERT (SELECT "lastFindingAt" FROM "AppDependencyReview" WHERE "appRequestId"='new') = timestamp '2026-12-03 07:00:00';
  ASSERT (SELECT "findingHistory" FROM "AppSecurityReview" WHERE "appRequestId"='new') = '{"deployedSource":"2026-12-01T07:00:00.000Z"}'::jsonb;
END $$;

-- A new partial warning can be saved before any fully successful main scan.
INSERT INTO "NightlyRepositoryScan" (repository, source) VALUES ('partial-first',
  jsonb_build_object('partialScan', pg_temp.source('2026-12-03T07:00:00Z', repeat('c', 40), true, false)));
UPDATE "NightlyRepositoryScan" SET "successfulSha"=repeat('b', 40),
  source=pg_temp.source('2026-12-04T07:00:00Z', repeat('b', 40), false) WHERE repository='partial-first';
UPDATE "NightlyRepositoryScan" SET source=pg_temp.source('2026-11-30T07:00:00Z', repeat('b', 40), true) WHERE repository='partial-first';
DO $$ BEGIN
  ASSERT (SELECT "lastFindingAt" FROM "NightlyRepositoryScan" WHERE repository='partial-first') = timestamp '2026-12-03 07:00:00';
END $$;

-- Use the same conflict write and registration lock as the pilot save path.
CREATE FUNCTION pg_temp.save_pilot(at_time timestamp, receipt jsonb) RETURNS void LANGUAGE sql AS $$
  INSERT INTO "AppSecurityReview" ("appRequestId", "repositoryUrl", "checkedAt", results)
  SELECT id, "repositoryUrl", at_time, receipt FROM "AppRequest" WHERE id='app' AND "userId"='owner' FOR SHARE
  ON CONFLICT ("appRequestId") DO UPDATE SET "repositoryUrl"=EXCLUDED."repositoryUrl", "checkedAt"=EXCLUDED."checkedAt", results=EXCLUDED.results
$$;
UPDATE "AppRequest" SET "repositoryUrl"=upper("repositoryUrl") WHERE id='app';
SELECT pg_temp.save_pilot('2026-12-04 07:00:00', jsonb_build_object('dependency', pg_temp.dependency('2026-12-04T07:00:00Z', false),
  'checks', jsonb_build_array(pg_temp.check_receipt('login', 'api', 'coverage-gap', null))));
SELECT pg_temp.save_pilot('2026-12-03 07:00:00', jsonb_build_object('checks', jsonb_build_array(
  pg_temp.check_receipt('login', 'api', 'finding', '2026-12-03T07:00:00Z'), pg_temp.check_receipt('access', 'api', 'finding', '2026-12-01T08:00:00Z'))));
DO $$ BEGIN
  ASSERT (SELECT "checkedAt" FROM "AppSecurityReview" WHERE "appRequestId"='app') = timestamp '2026-12-04 07:00:00';
  ASSERT (SELECT results#>>'{checks,0,outcome}' FROM "AppSecurityReview" WHERE "appRequestId"='app') = 'coverage-gap';
  ASSERT (SELECT "findingHistory" FROM "AppSecurityReview" WHERE "appRequestId"='app') =
    '{"dependency":"2026-12-01T07:00:00.000Z","deployedSource":"2026-12-02T07:00:00.000Z","checks":[
       {"rule":"access","component":"api","lastFoundAt":"2026-12-01T08:00:00.000Z"},
       {"rule":"login","component":"api","lastFoundAt":"2026-12-03T07:00:00.000Z"},
       {"rule":"login","component":"web","lastFoundAt":"2026-12-01T07:00:00.000Z"}]}'::jsonb;
END $$;
UPDATE "AppRequest" SET "repositoryUrl"='https://github.com/example/replacement' WHERE id='app';
SELECT pg_temp.save_pilot('2026-12-01 07:00:00', jsonb_build_object('dependency', pg_temp.dependency('2026-12-01T07:00:00Z', false)));
DO $$ BEGIN
  ASSERT (SELECT "findingHistory" FROM "AppSecurityReview" WHERE "appRequestId"='app') IS NULL;
END $$;

-- Race two connections on a single GitHub cache key. The later clean set remains
-- current while the older positive, arriving last, advances the earlier history.
CREATE EXTENSION dblink WITH SCHEMA :"fixture_schema";
SELECT dblink_connect('newer', 'dbname=' || current_database()), dblink_connect('older', 'dbname=' || current_database());
SELECT dblink_exec('newer', format('SET search_path TO %I, pg_catalog', :'fixture_schema'));
SELECT dblink_exec('older', format('SET search_path TO %I, pg_catalog', :'fixture_schema'));
SELECT dblink_exec('newer', 'BEGIN');
SELECT dblink_exec('newer', format(
  'UPDATE "AppDependencyReview" SET "checkedAt"=%L, dependency=%L WHERE "appRequestId"=%L AND repository=%L',
  '2026-12-05 07:00:00', pg_temp.dependency('2026-12-05T07:00:00Z', false), 'app', 'https://github.com/example/app'));
SELECT dblink_send_query('older', format(
  'INSERT INTO "AppDependencyReview" ("appRequestId",repository,"checkedAt",dependency) VALUES (%L,%L,%L,%L)
   ON CONFLICT ("appRequestId",repository) DO UPDATE SET "checkedAt"=EXCLUDED."checkedAt",dependency=EXCLUDED.dependency
   RETURNING "checkedAt","lastFindingAt",dependency', 'app', 'https://github.com/example/app', '2026-12-03 07:00:00', pg_temp.dependency('2026-12-03T07:00:00Z', true)));
SELECT dblink_exec('newer', 'COMMIT');
CREATE TEMP TABLE accepted AS SELECT * FROM dblink_get_result('older') AS t(checked_at timestamp, last_positive timestamp, dependency jsonb);
DO $$ BEGIN
  ASSERT (SELECT checked_at FROM accepted) = timestamp '2026-12-05 07:00:00';
  ASSERT (SELECT last_positive FROM accepted) = timestamp '2026-12-03 07:00:00';
  ASSERT (SELECT dependency->'alerts' FROM accepted) = '[]'::jsonb;
  ASSERT (SELECT "lastFindingAt" FROM "AppDependencyReview" WHERE "appRequestId"='other') IS NULL;
END $$;
SELECT dblink_disconnect('newer'), dblink_disconnect('older');

UPDATE "AppDependencyReview" SET "checkedAt"='2026-12-06 07:00:00', dependency=pg_temp.dependency('2026-12-06T07:00:00Z', true)
  WHERE "appRequestId"='app' AND repository LIKE 'https:%';
UPDATE "AppDependencyReview" SET "checkedAt"='2026-12-06 07:00:00', dependency=pg_temp.dependency('2026-12-06T07:00:00Z', false)
  WHERE "appRequestId"='app' AND repository LIKE 'https:%';
DO $$ BEGIN
  ASSERT (SELECT jsonb_array_length(dependency->'alerts') FROM "AppDependencyReview" WHERE "appRequestId"='app' AND repository LIKE 'https:%') = 1;
END $$;
SET client_min_messages TO warning;
DROP SCHEMA :"fixture_schema" CASCADE;
\echo Finding history backfill, identity, partial evidence, and concurrent writes passed.
