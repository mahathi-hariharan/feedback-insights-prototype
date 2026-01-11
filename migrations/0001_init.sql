-- Migration number: 0001 	 2026-01-11T01:40:06.652Z
CREATE TABLE IF NOT EXISTS feedback (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  source TEXT,
  message TEXT NOT NULL,
  created_at TEXT DEFAULT (datetime('now')),
  sentiment TEXT,
  summary TEXT
);

