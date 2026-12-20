-- Rows per table, to compare a copy with the original (backup.sh, restore.sh).
SELECT format('SELECT %L, count(*) FROM public.%I', tablename, tablename) FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename \gexec
