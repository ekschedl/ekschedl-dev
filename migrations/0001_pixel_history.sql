-- Legt die D1-Tabelle und Indizes für den Chatverlauf an.
-- Erhält vorhandene Einträge. Als D1-Migration genau einmal anwenden.
CREATE TABLE IF NOT EXISTS chat_history (
    id INTEGER PRIMARY KEY,
    question TEXT NOT NULL,
    answer TEXT NOT NULL,
    created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

ALTER TABLE chat_history ADD COLUMN request_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS chat_history_request_id ON chat_history (request_id);
CREATE INDEX IF NOT EXISTS chat_history_created_at ON chat_history (datetime(created_at));
