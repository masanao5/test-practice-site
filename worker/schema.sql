-- テスト等練習サイト D1 スキーマ（設計書 8.2）
-- IDは文字列、日時はUTCのISO文字列。

CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  school_no TEXT UNIQUE,
  status TEXT NOT NULL DEFAULT 'provisional', -- active | provisional
  grade TEXT,
  klass TEXT,
  name TEXT,
  nickname TEXT,
  google_sub TEXT UNIQUE,
  school_email_hash TEXT,                      -- 10.1 名簿メールのSHA-256（初回照合用）
  role TEXT NOT NULL DEFAULT 'student',       -- student | teacher | admin | guest
  rank_opt_in INTEGER NOT NULL DEFAULT 0,
  research_consent INTEGER NOT NULL DEFAULT 0,
  consent_at TEXT,
  terms_version TEXT,                          -- 利用規約に同意した版
  terms_at TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS email_auth (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  email_enc TEXT NOT NULL,                    -- 表示用のマスク済みアドレス（平文は保存しない）
  email_hash TEXT NOT NULL UNIQUE,
  status TEXT NOT NULL DEFAULT 'pending',     -- pending | verified
  code_hash TEXT,
  expires_at TEXT,
  attempts INTEGER NOT NULL DEFAULT 0,
  last_sent_at TEXT,
  sent_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash TEXT NOT NULL UNIQUE,
  csrf TEXT NOT NULL,
  device_name TEXT,
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  absolute_expires_at TEXT NOT NULL,
  revoked_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_sessions_user ON sessions(user_id);

CREATE TABLE IF NOT EXISTS rate_limits (
  bucket TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  window_start TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS books (
  id TEXT PRIMARY KEY,
  subject TEXT NOT NULL,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1,
  owner_id TEXT REFERENCES users(id),
  scope TEXT NOT NULL DEFAULT 'school',
  scope_target TEXT,
  note TEXT,
  item_count INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS items (
  id TEXT PRIMARY KEY,
  book_id TEXT NOT NULL REFERENCES books(id) ON DELETE CASCADE,
  no INTEGER,
  prompt TEXT NOT NULL,
  answer TEXT NOT NULL,
  group_no INTEGER,
  pos TEXT,
  example TEXT,
  gen TEXT,
  distractors TEXT,
  reading TEXT,
  sentence TEXT
);
CREATE UNIQUE INDEX IF NOT EXISTS ux_items_book_no ON items(book_id, no);

CREATE TABLE IF NOT EXISTS item_state (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  item_id TEXT NOT NULL,
  dir TEXT NOT NULL DEFAULT 'fwd',
  asked INTEGER NOT NULL DEFAULT 0,
  correct INTEGER NOT NULL DEFAULT 0,
  err REAL NOT NULL DEFAULT 0,
  last_asked INTEGER,
  last_wrong INTEGER,
  last_ok_day TEXT,
  ok_days INTEGER NOT NULL DEFAULT 0,
  ms_ema REAL,
  streak INTEGER NOT NULL DEFAULT 0,
  typed_ok_streak INTEGER NOT NULL DEFAULT 0,
  level INTEGER NOT NULL DEFAULT 0,
  err_seed INTEGER,
  client_at INTEGER,
  PRIMARY KEY (user_id, item_id, dir)
);

CREATE TABLE IF NOT EXISTS daily_log (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  date TEXT NOT NULL,
  cnt_self INTEGER NOT NULL DEFAULT 0,
  cnt_choice INTEGER NOT NULL DEFAULT 0,
  cnt_typed INTEGER NOT NULL DEFAULT 0,
  cnt_ranked INTEGER NOT NULL DEFAULT 0,
  discarded INTEGER NOT NULL DEFAULT 0,
  sum_ms INTEGER NOT NULL DEFAULT 0,
  study_sec INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (user_id, date)
);

CREATE TABLE IF NOT EXISTS sync_events (
  event_id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  received_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_sync_events_user ON sync_events(user_id, received_at);

CREATE TABLE IF NOT EXISTS notices (
  id TEXT PRIMARY KEY,
  body TEXT NOT NULL,
  audience TEXT NOT NULL DEFAULT 'all',
  created_by TEXT,
  author TEXT NOT NULL,
  created_at TEXT NOT NULL,
  importance TEXT NOT NULL DEFAULT 'normal',   -- normal | important
  title TEXT,
  updated_at TEXT
);

CREATE TABLE IF NOT EXISTS notice_reads (
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  notice_id TEXT NOT NULL REFERENCES notices(id) ON DELETE CASCADE,
  read_at TEXT NOT NULL,
  PRIMARY KEY (user_id, notice_id)
);

CREATE TABLE IF NOT EXISTS audit_log (
  id TEXT PRIMARY KEY,
  actor_id TEXT,
  action TEXT NOT NULL,
  target_id TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS ranking_cache (
  period TEXT NOT NULL,
  scope TEXT NOT NULL,
  scope_id TEXT NOT NULL,
  value REAL NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (period, scope, scope_id)
);

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
