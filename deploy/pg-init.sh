#!/bin/sh
# Local/staging PostgreSQL only (the "local-db" profile). Runs once, when the database is first created.
# The app connects as maiki_app: NOT a superuser and without BYPASSRLS, so the row-level security between
# properties applies to it. It owns the schema so that migrations can run at start-up (FORCE ROW LEVEL SECURITY
# still applies to the owner).
set -eu
psql -v ON_ERROR_STOP=1 --username "$POSTGRES_USER" --dbname "$POSTGRES_DB" <<SQL
CREATE ROLE maiki_app LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS PASSWORD '${MAIKI_APP_PASSWORD}';
ALTER DATABASE "$POSTGRES_DB" OWNER TO maiki_app;
ALTER SCHEMA public OWNER TO maiki_app;
CREATE EXTENSION IF NOT EXISTS "uuid-ossp";
CREATE EXTENSION IF NOT EXISTS pg_stat_statements; -- the library is loaded by docker-compose.yml
SQL
PGPASSWORD="$MAIKI_APP_PASSWORD" psql -v ON_ERROR_STOP=1 --username maiki_app --dbname "$POSTGRES_DB" -f /maiki/schema.postgres.sql
