-- Idempotency keys (lib/idempotency.js): the first answer to a request that carries an Idempotency-Key, kept 24 hours,
-- so a phone that sends an action again after a lost reply gets that answer back instead of doing it twice.
-- One account's keys never match another's. status is NULL while the first request is still running.
CREATE TABLE idempotency_keys (
  user_id      TEXT NOT NULL,
  idem_key     TEXT NOT NULL,
  request_hash TEXT NOT NULL,
  status       INTEGER,
  response     TEXT,
  created_at   TIMESTAMPTZ NOT NULL,
  PRIMARY KEY (user_id, idem_key)
);
CREATE INDEX idempotency_age ON idempotency_keys(created_at);
