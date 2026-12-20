CREATE TABLE IF NOT EXISTS preview_sessions (
  id TEXT PRIMARY KEY,
  expires INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS preview_sessions_expiry ON preview_sessions(expires);
