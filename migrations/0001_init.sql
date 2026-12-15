CREATE TABLE purchases (
  id         TEXT PRIMARY KEY,
  date       TEXT NOT NULL,            -- YYYY-MM-DD
  time       TEXT NOT NULL,            -- HH:MM
  shop       TEXT NOT NULL,
  total      INTEGER NOT NULL CHECK (total >= 0),
  payment    TEXT NOT NULL DEFAULT '',
  note       TEXT NOT NULL DEFAULT '',
  receipt    TEXT NOT NULL DEFAULT '',
  bag        TEXT NOT NULL DEFAULT '',
  checked    INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE INDEX idx_purchases_date ON purchases (date);

CREATE TABLE purchase_lines (
  id          INTEGER PRIMARY KEY AUTOINCREMENT,
  purchase_id TEXT NOT NULL REFERENCES purchases (id) ON DELETE CASCADE,
  name        TEXT NOT NULL,
  qty         INTEGER NOT NULL,
  price       INTEGER NOT NULL,
  category    TEXT NOT NULL DEFAULT '',
  subtotal    INTEGER NOT NULL
);

CREATE INDEX idx_lines_purchase ON purchase_lines (purchase_id);
