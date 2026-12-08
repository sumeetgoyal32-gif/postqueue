CREATE TABLE IF NOT EXISTS brands (
  id INTEGER PRIMARY KEY, name TEXT NOT NULL, voice TEXT NOT NULL DEFAULT '', link TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS channels (
  id INTEGER PRIMARY KEY, brand_id INTEGER NOT NULL, platform TEXT NOT NULL, external_id TEXT NOT NULL,
  name TEXT NOT NULL, tokens TEXT NOT NULL, expires_at INTEGER NOT NULL DEFAULT 0,
  per_day REAL NOT NULL DEFAULT 1, synced_at INTEGER NOT NULL DEFAULT 0, error TEXT,
  UNIQUE(platform, external_id)
);
CREATE TABLE IF NOT EXISTS posts (
  id INTEGER PRIMARY KEY, channel_id INTEGER NOT NULL, file_name TEXT, title TEXT NOT NULL DEFAULT '',
  caption TEXT NOT NULL DEFAULT '', publish_at INTEGER NOT NULL, status TEXT NOT NULL,
  media_key TEXT, container_id TEXT, external_id TEXT, attempts INTEGER NOT NULL DEFAULT 0,
  error TEXT, updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS posts_due ON posts(status, publish_at);
CREATE TABLE IF NOT EXISTS history (
  channel_id INTEGER NOT NULL, external_id TEXT NOT NULL, at INTEGER NOT NULL,
  views INTEGER, scheduled INTEGER NOT NULL DEFAULT 0, title TEXT,
  PRIMARY KEY (channel_id, external_id)
);
INSERT OR IGNORE INTO brands (id, name, voice, link) VALUES
  (1, 'My brand', 'Friendly and clear, with a strong hook in the first line.', '');
CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS metrics (
  channel_id INTEGER NOT NULL, external_id TEXT NOT NULL, likes INTEGER, comments INTEGER, url TEXT, PRIMARY KEY (channel_id, external_id));
