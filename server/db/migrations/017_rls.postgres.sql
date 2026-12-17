-- Row-level security: rows of one property can only be written by a request whose scope includes it
-- (lib/tenant.js decides the scope; maiki_can() is defined below; db/connection.js sets maiki.scope per query). Generated from one
-- table list together with 017_rls.postgres.sql, so both drivers protect the same tables.

-- '*' = every property, 'a,b' = those properties, unset or '' = none. NULL property (central teams) = shared.
CREATE OR REPLACE FUNCTION maiki_can(p TEXT) RETURNS BOOLEAN LANGUAGE sql STABLE AS $$
  SELECT p IS NULL
      OR COALESCE(current_setting('maiki.scope', true), '') = '*'
      OR p = ANY (string_to_array(COALESCE(current_setting('maiki.scope', true), ''), ','))
$$;
ALTER TABLE properties ENABLE ROW LEVEL SECURITY; ALTER TABLE properties FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON properties USING (maiki_can(id)) WITH CHECK (maiki_can(id));
ALTER TABLE property_secrets ENABLE ROW LEVEL SECURITY; ALTER TABLE property_secrets FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON property_secrets USING (maiki_can(property_id)) WITH CHECK (maiki_can(property_id));
ALTER TABLE invoices ENABLE ROW LEVEL SECURITY; ALTER TABLE invoices FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON invoices USING (maiki_can(property_id)) WITH CHECK (maiki_can(property_id));
ALTER TABLE isp_links ENABLE ROW LEVEL SECURITY; ALTER TABLE isp_links FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON isp_links USING (maiki_can(property_id)) WITH CHECK (maiki_can(property_id));
ALTER TABLE failover_events ENABLE ROW LEVEL SECURITY; ALTER TABLE failover_events FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON failover_events USING (maiki_can(property_id)) WITH CHECK (maiki_can(property_id));
ALTER TABLE rooms ENABLE ROW LEVEL SECURITY; ALTER TABLE rooms FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON rooms USING (maiki_can(property_id)) WITH CHECK (maiki_can(property_id));
ALTER TABLE maintenance_requests ENABLE ROW LEVEL SECURITY; ALTER TABLE maintenance_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON maintenance_requests USING (maiki_can(property_id)) WITH CHECK (maiki_can(property_id));
ALTER TABLE tickets ENABLE ROW LEVEL SECURITY; ALTER TABLE tickets FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON tickets USING (maiki_can(property_id)) WITH CHECK (maiki_can(property_id));
ALTER TABLE room_types ENABLE ROW LEVEL SECURITY; ALTER TABLE room_types FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON room_types USING (maiki_can(property_id)) WITH CHECK (maiki_can(property_id));
ALTER TABLE facilities ENABLE ROW LEVEL SECURITY; ALTER TABLE facilities FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON facilities USING (maiki_can(property_id)) WITH CHECK (maiki_can(property_id));
ALTER TABLE support_teams ENABLE ROW LEVEL SECURITY; ALTER TABLE support_teams FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON support_teams USING (maiki_can(property_id)) WITH CHECK (maiki_can(property_id));
ALTER TABLE room_amenities ENABLE ROW LEVEL SECURITY; ALTER TABLE room_amenities FORCE ROW LEVEL SECURITY;
-- room_amenities: visible and writable only when its rooms row is (that table's own policy filters the EXISTS).
CREATE POLICY tenant ON room_amenities USING (EXISTS (SELECT 1 FROM rooms x WHERE x.id = room_amenities.room_id)) WITH CHECK (EXISTS (SELECT 1 FROM rooms x WHERE x.id = room_amenities.room_id));
ALTER TABLE room_devices ENABLE ROW LEVEL SECURITY; ALTER TABLE room_devices FORCE ROW LEVEL SECURITY;
-- room_devices: visible and writable only when its rooms row is (that table's own policy filters the EXISTS).
CREATE POLICY tenant ON room_devices USING (EXISTS (SELECT 1 FROM rooms x WHERE x.id = room_devices.room_id)) WITH CHECK (EXISTS (SELECT 1 FROM rooms x WHERE x.id = room_devices.room_id));
ALTER TABLE room_access_codes ENABLE ROW LEVEL SECURITY; ALTER TABLE room_access_codes FORCE ROW LEVEL SECURITY;
-- room_access_codes: visible and writable only when its rooms row is (that table's own policy filters the EXISTS).
CREATE POLICY tenant ON room_access_codes USING (EXISTS (SELECT 1 FROM rooms x WHERE x.id = room_access_codes.room_id)) WITH CHECK (EXISTS (SELECT 1 FROM rooms x WHERE x.id = room_access_codes.room_id));
ALTER TABLE room_type_amenities ENABLE ROW LEVEL SECURITY; ALTER TABLE room_type_amenities FORCE ROW LEVEL SECURITY;
-- room_type_amenities: visible and writable only when its room_types row is (that table's own policy filters the EXISTS).
CREATE POLICY tenant ON room_type_amenities USING (EXISTS (SELECT 1 FROM room_types x WHERE x.id = room_type_amenities.room_type_id)) WITH CHECK (EXISTS (SELECT 1 FROM room_types x WHERE x.id = room_type_amenities.room_type_id));
ALTER TABLE ticket_events ENABLE ROW LEVEL SECURITY; ALTER TABLE ticket_events FORCE ROW LEVEL SECURITY;
-- ticket_events: visible and writable only when its tickets row is (that table's own policy filters the EXISTS).
CREATE POLICY tenant ON ticket_events USING (EXISTS (SELECT 1 FROM tickets x WHERE x.id = ticket_events.ticket_id)) WITH CHECK (EXISTS (SELECT 1 FROM tickets x WHERE x.id = ticket_events.ticket_id));
ALTER TABLE attachments ENABLE ROW LEVEL SECURITY; ALTER TABLE attachments FORCE ROW LEVEL SECURITY;
-- attachments: visible and writable only when its tickets row is (that table's own policy filters the EXISTS).
CREATE POLICY tenant ON attachments USING (EXISTS (SELECT 1 FROM tickets x WHERE x.id = attachments.ticket_id)) WITH CHECK (EXISTS (SELECT 1 FROM tickets x WHERE x.id = attachments.ticket_id));
ALTER TABLE isp_readings ENABLE ROW LEVEL SECURITY; ALTER TABLE isp_readings FORCE ROW LEVEL SECURITY;
-- isp_readings: visible and writable only when its isp_links row is (that table's own policy filters the EXISTS).
CREATE POLICY tenant ON isp_readings USING (EXISTS (SELECT 1 FROM isp_links x WHERE x.id = isp_readings.isp_link_id)) WITH CHECK (EXISTS (SELECT 1 FROM isp_links x WHERE x.id = isp_readings.isp_link_id));
ALTER TABLE payment_attempts ENABLE ROW LEVEL SECURITY; ALTER TABLE payment_attempts FORCE ROW LEVEL SECURITY;
-- payment_attempts: visible and writable only when its invoices row is (that table's own policy filters the EXISTS).
CREATE POLICY tenant ON payment_attempts USING (EXISTS (SELECT 1 FROM invoices x WHERE x.id = payment_attempts.invoice_id)) WITH CHECK (EXISTS (SELECT 1 FROM invoices x WHERE x.id = payment_attempts.invoice_id));
