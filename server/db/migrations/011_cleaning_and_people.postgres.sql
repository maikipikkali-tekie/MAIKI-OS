-- Housekeeping: who is cleaning what now, and when it was last cleaned (rooms and facilities).
-- Separate from the room status: an occupied room can be serviced, an open facility can be cleaned.
ALTER TABLE rooms ADD COLUMN cleaning_started_at TIMESTAMPTZ;
ALTER TABLE rooms ADD COLUMN cleaning_started_by TEXT;
ALTER TABLE rooms ADD COLUMN last_cleaned_at TIMESTAMPTZ;
ALTER TABLE rooms ADD COLUMN last_cleaned_by TEXT;
ALTER TABLE facilities ADD COLUMN cleaning_started_at TIMESTAMPTZ;
ALTER TABLE facilities ADD COLUMN cleaning_started_by TEXT;
ALTER TABLE facilities ADD COLUMN last_cleaned_at TIMESTAMPTZ;
ALTER TABLE facilities ADD COLUMN last_cleaned_by TEXT;

-- People: admins add accounts from the Admin page and can switch them off without deleting their history.
ALTER TABLE users ADD COLUMN disabled_at TIMESTAMPTZ;
ALTER TABLE users ADD COLUMN created_by TEXT;
