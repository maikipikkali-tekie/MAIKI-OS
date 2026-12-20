-- A temporary password handed out by an admin stops working after a few days (MAIKI_TEMP_PASSWORD_DAYS).
-- Empty = the password does not expire: the person chose it, or it is the first-boot password.
ALTER TABLE users ADD COLUMN temp_password_expires_at TIMESTAMPTZ;
