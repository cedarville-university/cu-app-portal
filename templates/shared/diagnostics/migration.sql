CREATE TABLE cu_launch_diagnostics (
  operation_id UUID PRIMARY KEY,
  value TEXT NOT NULL CHECK (length(value) = 64),
  expires_at TIMESTAMPTZ NOT NULL
);
CREATE INDEX cu_launch_diagnostics_expiry ON cu_launch_diagnostics(expires_at);
