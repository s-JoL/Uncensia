PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;
PRAGMA synchronous = NORMAL;
-- Streaming deltas are written and then pruned continuously, so without
-- incremental vacuum the file only ever grows: the pages come free but stay
-- allocated. This only takes on a database created with it, which is why
-- `Db.reclaim` converts an older file.
PRAGMA auto_vacuum = INCREMENTAL;
-- A checkpointed WAL keeps its high-water mark forever unless capped.
PRAGMA journal_size_limit = 16777216;
-- A tool call and an HTTP write can reach the file at the same time; without a
-- timeout the loser fails immediately instead of waiting out the other's commit.
PRAGMA busy_timeout = 5000;
-- SQLite's own default is 2 MiB of page cache and no mmap at all, which is sized
-- for a library embedded in anything rather than for one process that owns the
-- file. 64 MiB (negative means KiB, not pages, so the page size cannot change
-- what this means) holds the working set; 256 MiB of mmap lets a brute-force
-- vector scan read pages without copying them; temp tables and the sort spills
-- behind ORDER BY and the FTS5 queries stay off disk.
PRAGMA cache_size = -65536;
PRAGMA mmap_size = 268435456;
PRAGMA temp_store = MEMORY;

CREATE TABLE IF NOT EXISTS meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Stable evidence, separate from the editable file and transcript projections.
CREATE TABLE IF NOT EXISTS resource_history_refs (
  id TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  source_conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  entry_id TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS resource_sources (
  id TEXT PRIMARY KEY, file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  data TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS resource_quotes (
  id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE, data TEXT NOT NULL, created_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS message_feedback (
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  entry_id TEXT NOT NULL, text TEXT NOT NULL, created_at INTEGER NOT NULL,
  PRIMARY KEY(conversation_id, entry_id)
);
CREATE TABLE IF NOT EXISTS deliverables (
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  key TEXT NOT NULL, data TEXT NOT NULL, updated_at INTEGER NOT NULL,
  PRIMARY KEY(conversation_id, key)
);
CREATE TABLE IF NOT EXISTS deliverable_versions (
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  key TEXT NOT NULL, revision INTEGER NOT NULL, data TEXT NOT NULL,
  PRIMARY KEY(conversation_id, key, revision)
);

-- Every configuration value the web UI can edit. Stored as JSON so a new
-- capability never needs a migration just to be persisted.
CREATE TABLE IF NOT EXISTS settings (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);

-- AES-256-GCM ciphertext keyed by the on-disk master key. Values are never
-- returned over HTTP; callers only learn whether a name is present.
CREATE TABLE IF NOT EXISTS secrets (
  name       TEXT PRIMARY KEY,
  iv         BLOB NOT NULL,
  tag        BLOB NOT NULL,
  ciphertext BLOB NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  device     TEXT NOT NULL DEFAULT 'web',
  created_at INTEGER NOT NULL,
  last_seen  INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS providers (
  id         TEXT PRIMARY KEY,
  name       TEXT NOT NULL,
  base_url   TEXT NOT NULL,
  -- How the credential is presented, as `{"style","header","prefix"}` JSON.
  -- Null is `bearer`, which is what every OpenAI-compatible endpoint wants.
  auth       TEXT,
  enabled    INTEGER NOT NULL DEFAULT 1,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS models (
  id                 TEXT PRIMARY KEY,
  provider_id        TEXT NOT NULL REFERENCES providers(id) ON DELETE CASCADE,
  name               TEXT NOT NULL,
  model              TEXT NOT NULL,
  enabled            INTEGER NOT NULL DEFAULT 1,
  pinned             INTEGER NOT NULL DEFAULT 1,
  agent_tool         INTEGER NOT NULL DEFAULT 0,
  reasoning          INTEGER NOT NULL DEFAULT 0,
  input              TEXT NOT NULL DEFAULT '["text"]',
  context_window     INTEGER NOT NULL DEFAULT 128000,
  max_tokens         INTEGER NOT NULL DEFAULT 8192,
  thinking_level     TEXT NOT NULL DEFAULT 'off',
  thinking_level_map TEXT,
  api_mode           TEXT NOT NULL DEFAULT 'openai-chat',
  -- Model capability; independent of its provider protocol.
  kind               TEXT NOT NULL DEFAULT 'chat',
  ops                TEXT NOT NULL DEFAULT '[]',
  params             TEXT,
  system_prompt      TEXT,
  temperature        REAL,
  top_p              REAL,
  frequency_penalty  REAL,
  presence_penalty   REAL,
  min_p              REAL,
  pricing            TEXT,
  compat             TEXT,
  sort_order         INTEGER NOT NULL DEFAULT 0,
  created_at         INTEGER NOT NULL,
  updated_at         INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS models_provider ON models(provider_id);

-- An explicit URL selects Streamable HTTP; otherwise command/args select stdio.
-- Remote rows store an empty command. Headers and child-process env are separate.
CREATE TABLE IF NOT EXISTS mcp_servers (
  id         TEXT PRIMARY KEY,
  title      TEXT NOT NULL,
  enabled    INTEGER NOT NULL DEFAULT 1,
  command    TEXT NOT NULL,
  url        TEXT,
  args       TEXT NOT NULL DEFAULT '[]',
  env        TEXT NOT NULL DEFAULT '{}',
  -- Sent on every remote request, as a JSON object. `env` is the stdio half of
  -- the same idea and is not reused for it: one is a child's environment.
  headers    TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS conversations (
  id         TEXT PRIMARY KEY,
  title      TEXT NOT NULL DEFAULT 'New conversation',
  model_id   TEXT NOT NULL,
  archived   INTEGER NOT NULL DEFAULT 0,
  roleplay   TEXT NOT NULL DEFAULT '{"enabled":false,"character":"","persona":"","world":"","scene":"","style":""}',
  visual_continuity TEXT NOT NULL DEFAULT '{"enabled":false,"description":"","references":[],"lastImageId":null,"lastPrompt":""}',
  notes      TEXT NOT NULL DEFAULT '[]',
  author_note TEXT NOT NULL DEFAULT '',
  lorebook   TEXT NOT NULL DEFAULT '[]',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS conversations_updated ON conversations(archived, updated_at DESC);

-- One row per AgentMessage. `content` is the persisted (image-stripped) form;
-- base64 image payloads live in files/ on disk and are referenced by image_ref.
--
-- This table is a projection of the conversation's session tree in
-- sessions-sdk/, which is the transcript's source of truth. `entry_id` is the
-- tree entry a row was projected from: it is how a client sequence number turns
-- back into a point in the tree that a rewind can move the branch to.
CREATE TABLE IF NOT EXISTS messages (
  id              TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  seq             INTEGER NOT NULL,
  role            TEXT NOT NULL,
  content         TEXT NOT NULL,
  entry_id        TEXT,
  created_at      INTEGER NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS messages_order ON messages(conversation_id, seq);
CREATE INDEX IF NOT EXISTS messages_entry ON messages(entry_id);

-- Index only visible prose on the current branch, not tool payloads or reasoning.
-- This derived index caches prose only. JSONL and messages retain full history.
-- https://www.sqlite.org/fts5.html#the_trigram_tokenizer
CREATE VIEW IF NOT EXISTS message_text AS
SELECT rowid, COALESCE(CASE json_type(content, '$.content')
  WHEN 'text' THEN json_extract(content, '$.content')
  WHEN 'array' THEN (
    SELECT group_concat(json_extract(part.value, '$.text'), char(10))
    FROM json_each(messages.content, '$.content') AS part
    WHERE part.type = 'object' AND json_extract(part.value, '$.type') = 'text'
  ) END, '') AS text
FROM messages
WHERE role IN ('user', 'assistant')
   OR (role = 'custom' AND json_extract(content, '$.display') = 1);

CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
  text, tokenize = 'trigram'
);
CREATE TRIGGER IF NOT EXISTS messages_ai AFTER INSERT ON messages BEGIN
  INSERT INTO messages_fts(rowid, text) SELECT rowid, text FROM message_text WHERE rowid = new.rowid;
END;
CREATE TRIGGER IF NOT EXISTS messages_bd BEFORE DELETE ON messages BEGIN
  DELETE FROM messages_fts WHERE rowid = old.rowid;
END;
CREATE TRIGGER IF NOT EXISTS messages_bu BEFORE UPDATE ON messages BEGIN
  DELETE FROM messages_fts WHERE rowid = old.rowid;
END;
CREATE TRIGGER IF NOT EXISTS messages_au AFTER UPDATE ON messages BEGIN
  INSERT INTO messages_fts(rowid, text) SELECT rowid, text FROM message_text WHERE rowid = new.rowid;
END;

CREATE TABLE IF NOT EXISTS runs (
  id              TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  status          TEXT NOT NULL,
  model_id        TEXT NOT NULL,
  error           TEXT,
  task_id         TEXT,
  input_tokens    INTEGER NOT NULL DEFAULT 0,
  output_tokens   INTEGER NOT NULL DEFAULT 0,
  cache_read_tokens  INTEGER NOT NULL DEFAULT 0,
  cache_write_tokens INTEGER NOT NULL DEFAULT 0,
  cost            REAL NOT NULL DEFAULT 0,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS runs_conversation ON runs(conversation_id, created_at DESC);

-- Durable scheduled turns. They enter the exact same Runtime as an interactive
-- run, so background work never becomes a weaker second agent implementation.
CREATE TABLE IF NOT EXISTS background_tasks (
  id              TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  prompt          TEXT NOT NULL,
  model_id        TEXT NOT NULL,
  run_at          INTEGER NOT NULL,
  status          TEXT NOT NULL DEFAULT 'pending',
  run_id          TEXT,
  error           TEXT,
  state           TEXT NOT NULL DEFAULT '{}',
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS background_tasks_due ON background_tasks(status, run_at);

-- Durable, monotonically increasing event log. Clients resume a stream with
-- Last-Event-ID = seq, so the id must never be reused.
CREATE TABLE IF NOT EXISTS events (
  seq             INTEGER PRIMARY KEY AUTOINCREMENT,
  run_id          TEXT NOT NULL,
  conversation_id TEXT NOT NULL,
  type            TEXT NOT NULL,
  data            TEXT NOT NULL,
  created_at      INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS events_run ON events(run_id, seq);
CREATE INDEX IF NOT EXISTS events_conversation ON events(conversation_id, seq);

-- One row per destructive tool call that a person has to authorise. Keyed by
-- the tool call id, so a retried gate finds the existing decision instead of
-- asking twice, and a decision survives a refresh, a reconnect or a restart.
CREATE TABLE IF NOT EXISTS approvals (
  id              TEXT PRIMARY KEY,
  run_id          TEXT NOT NULL,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  tool_name       TEXT NOT NULL,
  action          TEXT NOT NULL,
  summary         TEXT NOT NULL,
  detail          TEXT NOT NULL DEFAULT '{}',
  status          TEXT NOT NULL DEFAULT 'pending',
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS approvals_pending ON approvals(status, created_at);
CREATE INDEX IF NOT EXISTS approvals_conversation ON approvals(conversation_id, created_at DESC);

CREATE TABLE IF NOT EXISTS questions (
  id              TEXT PRIMARY KEY,
  run_id          TEXT NOT NULL,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  kind            TEXT NOT NULL,
  title           TEXT NOT NULL,
  message         TEXT NOT NULL DEFAULT '',
  options         TEXT NOT NULL DEFAULT '[]',
  placeholder     TEXT NOT NULL DEFAULT '',
  status          TEXT NOT NULL DEFAULT 'pending',
  answer          TEXT,
  created_at      INTEGER NOT NULL,
  updated_at      INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS questions_pending ON questions(status, created_at);
CREATE INDEX IF NOT EXISTS questions_conversation ON questions(conversation_id, created_at DESC);

-- Lessons the assistant proposes after a run: a preference to remember or a
-- skill to create or patch. Nothing is applied until the person accepts;
-- dismissed rows stay so the same lesson is not proposed again.
CREATE TABLE IF NOT EXISTS learning_proposals (
  id              TEXT PRIMARY KEY,
  conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
  run_id          TEXT,
  kind            TEXT NOT NULL,
  summary         TEXT NOT NULL,
  payload         TEXT NOT NULL,
  status          TEXT NOT NULL DEFAULT 'pending',
  result          TEXT,
  created_at      INTEGER NOT NULL,
  resolved_at     INTEGER
);
CREATE INDEX IF NOT EXISTS learning_proposals_conversation ON learning_proposals(conversation_id, created_at DESC);

CREATE TABLE IF NOT EXISTS memories (
  key        TEXT PRIMARY KEY,
  value      TEXT NOT NULL,
  tokens     INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL,
  source_conversation_id TEXT
);

CREATE TABLE IF NOT EXISTS files (
  id               TEXT PRIMARY KEY,
  name             TEXT NOT NULL,
  mime             TEXT NOT NULL,
  bytes            INTEGER NOT NULL,
  disk_path        TEXT NOT NULL,
  sha256           TEXT NOT NULL,
  conversation_id  TEXT,
  source           TEXT NOT NULL DEFAULT 'upload',
  embedding_status TEXT NOT NULL DEFAULT 'none',
  embedding_error  TEXT,
  page_count       INTEGER,
  width            INTEGER,
  height           INTEGER,
  created_at       INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS files_created ON files(created_at DESC);
-- Documents are content-addressed: an upload whose bytes are already in the
-- library reuses that row rather than opening a second one, so the same passage
-- is not chunked, embedded and retrieved twice. Every upload asks this question.
CREATE INDEX IF NOT EXISTS files_sha256 ON files(sha256);

CREATE TABLE IF NOT EXISTS chunks (
  id      TEXT PRIMARY KEY,
  file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  idx     INTEGER NOT NULL,
  page    INTEGER,
  text    TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS chunks_file ON chunks(file_id, idx);

-- Trigram tokenizer: substring matching works for Latin scripts and, unlike
-- unicode61, it also matches CJK text that has no whitespace word breaks.
CREATE VIRTUAL TABLE IF NOT EXISTS chunks_fts USING fts5(
  text,
  content = 'chunks',
  content_rowid = 'rowid',
  tokenize = 'trigram'
);

CREATE TRIGGER IF NOT EXISTS chunks_ai AFTER INSERT ON chunks BEGIN
  INSERT INTO chunks_fts(rowid, text) VALUES (new.rowid, new.text);
END;

CREATE TRIGGER IF NOT EXISTS chunks_ad AFTER DELETE ON chunks BEGIN
  INSERT INTO chunks_fts(chunks_fts, rowid, text) VALUES ('delete', old.rowid, old.text);
END;

CREATE TRIGGER IF NOT EXISTS chunks_au AFTER UPDATE ON chunks BEGIN
  INSERT INTO chunks_fts(chunks_fts, rowid, text) VALUES ('delete', old.rowid, old.text);
  INSERT INTO chunks_fts(rowid, text) VALUES (new.rowid, new.text);
END;

-- Source Float32 vectors, unit length at write time. LanceDB derives its local
-- search data from these rows; deleting that index never deletes source data.
CREATE TABLE IF NOT EXISTS embeddings (
  chunk_id TEXT PRIMARY KEY REFERENCES chunks(id) ON DELETE CASCADE,
  file_id  TEXT NOT NULL,
  model    TEXT NOT NULL,
  dim      INTEGER NOT NULL,
  vector   BLOB NOT NULL
);

CREATE INDEX IF NOT EXISTS embeddings_file ON embeddings(file_id);

CREATE TABLE IF NOT EXISTS image_assets (
  image_id         TEXT PRIMARY KEY,
  mime             TEXT NOT NULL DEFAULT 'image/png',
  width            INTEGER,
  height           INTEGER,
  provider         TEXT,
  model            TEXT,
  parent_image_ids TEXT NOT NULL DEFAULT '[]',
  created_at       INTEGER NOT NULL
);

-- Provenance for generated video, mirroring image_assets. The bytes sit beside
-- images in assets/files and get a files row, so the library and the gallery
-- need no new table to see them.
CREATE TABLE IF NOT EXISTS video_assets (
  video_id         TEXT PRIMARY KEY,
  mime             TEXT NOT NULL DEFAULT 'video/mp4',
  width            INTEGER,
  height           INTEGER,
  duration_ms      INTEGER,
  poster_image_id  TEXT,
  provider         TEXT,
  model            TEXT,
  parent_image_ids TEXT NOT NULL DEFAULT '[]',
  created_at       INTEGER NOT NULL
);

-- One row per generation request. The row is the whole state: a reconnecting
-- client reads it instead of replaying an event log, because a job emits no
-- incremental content the way a run does.
--
-- conversation_id is nullable and deliberately not a foreign key: a studio job
-- belongs to nobody's transcript, and deleting a conversation must not erase the
-- record of work that produced assets still in the library.
CREATE TABLE IF NOT EXISTS jobs (
  id              TEXT PRIMARY KEY,
  kind            TEXT NOT NULL,
  op              TEXT NOT NULL,
  model_id        TEXT NOT NULL,
  model_name      TEXT NOT NULL DEFAULT '',
  conversation_id TEXT,
  status          TEXT NOT NULL,
  progress        REAL,
  note            TEXT,
  params          TEXT NOT NULL DEFAULT '{}',
  sources         TEXT NOT NULL DEFAULT '[]',
  assets          TEXT NOT NULL DEFAULT '[]',
  error           TEXT,
  -- The backend's own id for the work, when it has one. Its presence is what
  -- makes a job resumable after a restart rather than lost.
  provider_job_id TEXT,
  created_at      INTEGER NOT NULL,
  started_at      INTEGER,
  finished_at     INTEGER,
  updated_at      INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS jobs_recent ON jobs(created_at DESC);
CREATE INDEX IF NOT EXISTS jobs_status ON jobs(status, created_at);

-- Membership never owns or deletes the underlying conversation/file.
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  instructions TEXT NOT NULL DEFAULT '',
  revision INTEGER NOT NULL DEFAULT 1,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS conversation_projects (
  conversation_id TEXT PRIMARY KEY REFERENCES conversations(id) ON DELETE CASCADE,
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE
);
CREATE INDEX IF NOT EXISTS conversation_projects_project ON conversation_projects(project_id);
CREATE TABLE IF NOT EXISTS project_files (
  project_id TEXT NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  file_id TEXT NOT NULL REFERENCES files(id) ON DELETE CASCADE,
  PRIMARY KEY(project_id,file_id)
);
CREATE INDEX IF NOT EXISTS project_files_file ON project_files(file_id);
