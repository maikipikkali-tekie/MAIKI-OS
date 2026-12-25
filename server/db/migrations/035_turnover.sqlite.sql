ALTER TABLE rooms ADD COLUMN cleaning_assignee TEXT REFERENCES users(id);
ALTER TABLE rooms ADD COLUMN turnover_check TEXT;
ALTER TABLE rooms ADD COLUMN shared_block INTEGER NOT NULL DEFAULT 0;
CREATE INDEX cleaning_queue ON rooms(property_id, cleaning_assignee) WHERE status='cleaning';
