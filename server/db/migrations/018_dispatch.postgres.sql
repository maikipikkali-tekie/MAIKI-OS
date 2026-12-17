-- Technicians belong to Maiki OS, not to a property. To fix a ticket they are dispatched to its property;
-- the dispatch gives access to that ticket (and its room) until the job is resolved, closed, cancelled,
-- reassigned or the technician is recalled.
CREATE TABLE dispatches (
    id             TEXT PRIMARY KEY,
    ticket_id      TEXT NOT NULL REFERENCES tickets(id),
    property_id    TEXT NOT NULL REFERENCES properties(id),
    technician_id  TEXT NOT NULL REFERENCES users(id),
    dispatched_by  TEXT NOT NULL REFERENCES users(id),
    note           TEXT NOT NULL DEFAULT '',
    created_at     TIMESTAMPTZ NOT NULL,
    ended_at       TIMESTAMPTZ,
    end_reason     TEXT CHECK (end_reason IN ('resolved','closed','cancelled','reassigned','recalled'))
);
CREATE INDEX idx_dispatch_tech ON dispatches(technician_id, ended_at);
CREATE UNIQUE INDEX idx_dispatch_active ON dispatches(ticket_id) WHERE ended_at IS NULL;
ALTER TABLE dispatches ENABLE ROW LEVEL SECURITY; ALTER TABLE dispatches FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON dispatches USING (maiki_can(property_id)) WITH CHECK (maiki_can(property_id));

-- Open jobs a field technician already holds carry over as dispatches, so nobody loses work in progress.
INSERT INTO dispatches (id, ticket_id, property_id, technician_id, dispatched_by, note, created_at)
SELECT 'dsp_mig_' || t.id, t.id, t.property_id, t.assignee_id,
       COALESCE((SELECT id FROM users WHERE role = 'admin' AND property_id IS NULL ORDER BY id LIMIT 1), t.assignee_id),
       'Carried over when technicians became Maiki OS staff', now()
  FROM tickets t JOIN users u ON u.id = t.assignee_id
 WHERE u.role = 'technician' AND t.status IN ('new','assigned','in_progress','pending_customer')
   AND u.id NOT IN (SELECT m.user_id FROM team_members m JOIN support_teams s ON s.id = m.team_id WHERE s.kind = 'central');

DELETE FROM team_members WHERE user_id IN (SELECT id FROM users WHERE role = 'technician')
  AND team_id IN (SELECT id FROM support_teams WHERE kind = 'site');
UPDATE users SET property_id = NULL WHERE role = 'technician';
