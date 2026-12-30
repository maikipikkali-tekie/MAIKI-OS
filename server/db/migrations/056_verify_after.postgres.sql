-- Risk-based re-check: when the threat detectors flag a sign-in on an account (a success after repeated failures, or a
-- privileged sign-in from an unknown device and address), every change from that account needs the password (and the
-- authenticator code) again. Sessions whose last proof is older than this moment may read but not change anything.
ALTER TABLE users ADD COLUMN IF NOT EXISTS verify_after TIMESTAMPTZ;
