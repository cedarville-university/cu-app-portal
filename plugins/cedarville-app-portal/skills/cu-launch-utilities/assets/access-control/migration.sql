-- Apply through the target app's normal versioned migration tooling.
-- Per-app database only. Shared databases require an app key in EVERY key/query.
-- Creates no policy: explicitly bootstrap approved administrators.
CREATE TABLE IF NOT EXISTS cu_launch_access_policy (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  revision bigint NOT NULL CHECK (revision BETWEEN 1 AND 9007199254740991),
  policy jsonb NOT NULL CHECK (jsonb_typeof(policy) = 'object'),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE IF NOT EXISTS cu_launch_access_identity (
  tenant_id uuid NOT NULL,
  object_id uuid NOT NULL,
  display_name text,
  email_label text,
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, object_id)
);
-- Trusted directory result labels only; rows here do not authorize membership.
CREATE TABLE IF NOT EXISTS cu_launch_access_group (
  tenant_id uuid NOT NULL,
  group_id uuid NOT NULL,
  display_name text NOT NULL,
  resolved_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, group_id)
);
-- Email/name are mutable display labels, never authorization keys.
CREATE TABLE IF NOT EXISTS cu_launch_access_audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  revision bigint NOT NULL UNIQUE,
  actor_tenant_id uuid NOT NULL,
  actor_object_id uuid NOT NULL,
  event text NOT NULL CHECK (event IN ('access-policy.bootstrapped', 'access-policy.updated', 'access-policy.recovered')),
  before_policy jsonb,
  after_policy jsonb NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now()
);
