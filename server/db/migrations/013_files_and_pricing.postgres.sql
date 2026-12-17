-- Photos move out of the database into files (uploads/ next to the server, or MAIKI_UPLOADS_DIR).
-- storage_key is the file's path inside that folder; data stays '' for files (old rows are moved at start-up).
ALTER TABLE attachments ADD COLUMN storage_key TEXT;

-- Facility prices (NULL = free / included in the stay) and the unit the price is for.
ALTER TABLE facilities ADD COLUMN price_kes INTEGER CHECK (price_kes IS NULL OR (price_kes >= 0 AND price_kes <= 10000000));
ALTER TABLE facilities ADD COLUMN price_unit TEXT;
-- Removing a facility hides it everywhere but keeps its tickets and history.
ALTER TABLE facilities ADD COLUMN removed_at TIMESTAMPTZ;
ALTER TABLE facilities ADD COLUMN removed_by TEXT;
