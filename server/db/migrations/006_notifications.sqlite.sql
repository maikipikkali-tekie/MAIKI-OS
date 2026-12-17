-- Outbox for SMS / WhatsApp alerts. A row is written in the same step as the event,
-- a worker delivers it, failures are retried with back-off, nothing is lost on restart.
ALTER TABLE users ADD COLUMN notify_channel TEXT NOT NULL DEFAULT 'sms' CHECK (notify_channel IN ('sms','whatsapp','none'));

CREATE TABLE notifications (
    id              TEXT PRIMARY KEY,
    channel         TEXT NOT NULL CHECK (channel IN ('sms','whatsapp')),
    user_id         TEXT REFERENCES users(id),
    to_phone        TEXT,
    template        TEXT NOT NULL,
    body            TEXT NOT NULL,
    ticket_id       TEXT REFERENCES tickets(id),
    dedupe_key      TEXT UNIQUE,                         -- one alert per event, even if the code runs twice
    status          TEXT NOT NULL DEFAULT 'queued' CHECK (status IN ('queued','sending','sent','failed','skipped')),
    attempts        INTEGER NOT NULL DEFAULT 0,
    next_attempt_at TEXT NOT NULL,
    last_error      TEXT,
    provider_ref    TEXT,
    created_at      TEXT NOT NULL,
    sent_at         TEXT
);
CREATE INDEX idx_notifications_due ON notifications(status, next_attempt_at);
CREATE INDEX idx_notifications_ticket ON notifications(ticket_id);
