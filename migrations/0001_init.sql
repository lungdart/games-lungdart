-- Users are keyed by GitHub id. username is their subdomain and never changes once claimed,
-- so a GitHub rename can't hand someone else's subdomain to a new account.
CREATE TABLE users (
  github_id  INTEGER PRIMARY KEY,
  username   TEXT NOT NULL UNIQUE,
  banned     INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL
);

CREATE TABLE sessions (
  token_hash TEXT PRIMARY KEY,
  username   TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE games (
  username    TEXT NOT NULL,
  slug        TEXT NOT NULL,
  title       TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  created_at  INTEGER NOT NULL,
  updated_at  INTEGER NOT NULL,
  PRIMARY KEY (username, slug)
);

CREATE TABLE files (
  username TEXT NOT NULL,
  slug     TEXT NOT NULL,
  path     TEXT NOT NULL,
  size     INTEGER NOT NULL,
  PRIMARY KEY (username, slug, path)
);

CREATE TABLE favourites (
  username   TEXT NOT NULL, -- who favourited
  owner      TEXT NOT NULL, -- game owner
  slug       TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  PRIMARY KEY (username, owner, slug)
);
CREATE INDEX favourites_game ON favourites (owner, slug);

CREATE TABLE publishes (
  username TEXT NOT NULL,
  at       INTEGER NOT NULL
);
CREATE INDEX publishes_user_at ON publishes (username, at);
