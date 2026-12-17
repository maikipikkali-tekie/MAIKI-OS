-- Phone alerts (Web Push): one row per phone that said "allow alerts". A phone belongs to a person, not a
-- property (a Maiki technician works across properties), so these rows carry no property and are only ever
-- read or changed by the person's own id (routes/me.js, lib/webpush.js). They hold no ticket data: just
-- where to send and the phone's public key.
CREATE TABLE push_subscriptions (
    id          TEXT PRIMARY KEY,
    user_id     TEXT NOT NULL REFERENCES users(id),
    endpoint    TEXT NOT NULL,
    p256dh      TEXT NOT NULL,
    auth        TEXT NOT NULL,
    created_at  TIMESTAMPTZ NOT NULL,
    last_ok_at  TIMESTAMPTZ,
    fails       INTEGER NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX idx_push_endpoint ON push_subscriptions(endpoint);
CREATE INDEX idx_push_user ON push_subscriptions(user_id, created_at);
