-- migrate-06: per-purchase structure for the clerk cart.
-- Every line of one purchase shares purchase_id; cash tendered + change are
-- stored on each of its lines so a receipt can be rebuilt from any of them.
-- Run once: wrangler d1 execute sales-notes --remote --file=worker/migrate-06.sql
-- Backward compatible: old rows get '' / 0 and keep syncing untouched.
ALTER TABLE entries ADD COLUMN purchase_id TEXT NOT NULL DEFAULT '';
ALTER TABLE entries ADD COLUMN pay REAL NOT NULL DEFAULT 0;
ALTER TABLE entries ADD COLUMN change REAL NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_entries_purchase ON entries(purchase_id);
