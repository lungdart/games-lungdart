-- One playable character per user, stored as a small JSON settings object (see src/avatar.ts).
CREATE TABLE avatars (
  username   TEXT PRIMARY KEY,
  data       TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
