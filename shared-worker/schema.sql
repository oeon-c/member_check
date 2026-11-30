CREATE TABLE IF NOT EXISTS shared_state (
  id TEXT PRIMARY KEY CHECK (id = 'main'),
  state_json TEXT NOT NULL,
  revision INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);
