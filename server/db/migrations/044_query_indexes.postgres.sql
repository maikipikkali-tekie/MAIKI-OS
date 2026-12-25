-- Indexes found with scripts/explain.js on a year of data for 5 properties × 300 units (scripts/seed-volume.js).
-- Unpaid invoices of a property (the "money owed" list on Finance), without walking every stay it ever had.
CREATE INDEX IF NOT EXISTS invoices_open ON invoices(property_id, status, stay_id);
-- The newest tickets across all properties (support desk and admin queues), without sorting the whole table.
CREATE INDEX IF NOT EXISTS tickets_updated ON tickets(updated_at);
