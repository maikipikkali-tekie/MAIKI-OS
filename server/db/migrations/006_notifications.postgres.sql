ALTER TABLE users ADD COLUMN IF NOT EXISTS notify_channel TEXT NOT NULL DEFAULT 'sms' CHECK (notify_channel IN ('sms','whatsapp','none'));

CREATE TABLE notifications (
    id              TEXT PRIMARY KEY,
    channel         TEXT NOT NULL CHECK (channel IN ('sms','whatsapp')),
    user_id         TEXT REFERENCES users(id),
    to_phone        TEXT,
    template        TEXT NOT NULL,
    body            TEXT NOT NULL,
    ticket_id       TEXT REFERENCES tickets(id),
    dedupe_key      TEXT UNIQUE,
    status          TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sending','sent','failed','skipped')),
    attempts        INTEGER NOT NULL DEFAULT 0,
    next_attempt_at TIMESTAMPTZ NOT NULL,
    last_error      TEXT,
    provider_ref    TEXT,
    created_at      TIMESTAMPTZ NOT NULL,
    sent_at         TIMESTAMPTZ
);
CREATE INDEX idx_notifications_due ON notifications(status, next_attempt_at);
CREATE INDEX idx_notifications_ticket ON notifications(ticket_id);
