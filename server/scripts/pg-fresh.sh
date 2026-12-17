#!/bin/sh
# Create a fresh PostgreSQL database with the base schema. Usage: scripts/pg-fresh.sh <dbname>
# Uses PGHOST/PGPORT/PGUSER from the environment (defaults: 127.0.0.1:5433 postgres).
set -e
DB="$1"; H="${PGHOST:-127.0.0.1}"; P="${PGPORT:-5433}"; U="${PGUSER:-postgres}"
psql -q -h "$H" -p "$P" -U "$U" -d postgres -c "DROP DATABASE IF EXISTS $DB" -c "CREATE DATABASE $DB"
psql -q -v ON_ERROR_STOP=1 -h "$H" -p "$P" -U "$U" -d "$DB" -f "$(dirname "$0")/../db/schema.postgres.sql" >/dev/null
