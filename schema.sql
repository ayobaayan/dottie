-- Dottie's Learning Worlds: database setup for Cloudflare D1.
-- Paste this whole file into Cloudflare > Storage & Databases > D1 > your database > Console, then run it.
-- It is safe to run more than once.

-- Parents' accounts. Passwords and recovery codes are stored only as salted hashes.
CREATE TABLE IF NOT EXISTS users (
  id            TEXT PRIMARY KEY,
  email         TEXT NOT NULL UNIQUE COLLATE NOCASE,
  pass_hash     TEXT NOT NULL,
  pass_salt     TEXT NOT NULL,
  recovery_hash TEXT NOT NULL,
  pin_hash      TEXT NOT NULL DEFAULT '',
  failed        INTEGER NOT NULL DEFAULT 0,
  locked_until  INTEGER NOT NULL DEFAULT 0,
  created_at    INTEGER NOT NULL
);

-- Signed-in browsers. Only a hash of each session token is stored.
CREATE TABLE IF NOT EXISTS sessions (
  token_hash  TEXT PRIMARY KEY,
  user_id     TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  expires_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS sessions_user_idx ON sessions (user_id);

-- One row per child profile. progress holds the game's saved state as JSON.
CREATE TABLE IF NOT EXISTS children (
  id          TEXT PRIMARY KEY,
  parent_id   TEXT NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  name        TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 40),
  game        TEXT NOT NULL CHECK (game IN ('little', 'discovery')),
  progress    TEXT NOT NULL DEFAULT '{}',
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS children_parent_idx ON children (parent_id);
