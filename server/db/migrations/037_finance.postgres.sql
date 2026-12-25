ALTER TABLE room_stays ADD COLUMN billing_mode TEXT;
ALTER TABLE room_stays ADD COLUMN billing_amount INTEGER;
ALTER TABLE room_stays ADD COLUMN billing_by TEXT REFERENCES users(id);
ALTER TABLE room_stays ADD COLUMN billed_through TEXT;
ALTER TABLE invoices ADD COLUMN billing_key TEXT;
ALTER TABLE invoices ADD COLUMN received NUMERIC(12,2) NOT NULL DEFAULT 0;
UPDATE invoices SET received=amount WHERE status='paid';
CREATE UNIQUE INDEX invoice_post_once ON invoices(stay_id,billing_key);
CREATE INDEX stay_billing ON room_stays(status,billing_mode,billed_through);
CREATE TABLE stay_entries (
  id TEXT PRIMARY KEY, property_id TEXT NOT NULL REFERENCES properties(id),
  stay_id TEXT NOT NULL REFERENCES room_stays(id), invoice_id TEXT REFERENCES invoices(id),
  kind TEXT NOT NULL CHECK(kind IN ('receipt','refund','deposit','return')),
  method TEXT NOT NULL, reference TEXT NOT NULL, amount NUMERIC(12,2) NOT NULL CHECK(amount>0),
  reason TEXT NOT NULL, created_by TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL,
  UNIQUE(property_id,reference)
);
CREATE INDEX entry_date ON stay_entries(property_id,created_at);
CREATE INDEX entry_stay ON stay_entries(stay_id);
CREATE TABLE finance_closes (
  property_id TEXT NOT NULL REFERENCES properties(id), day TEXT NOT NULL,
  summary TEXT NOT NULL, created_by TEXT NOT NULL, created_at TIMESTAMPTZ NOT NULL,
  PRIMARY KEY(property_id,day)
);
ALTER TABLE stay_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE stay_entries FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON stay_entries USING (maiki_can(property_id)) WITH CHECK (maiki_can(property_id));
ALTER TABLE finance_closes ENABLE ROW LEVEL SECURITY;
ALTER TABLE finance_closes FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON finance_closes USING (maiki_can(property_id)) WITH CHECK (maiki_can(property_id));
