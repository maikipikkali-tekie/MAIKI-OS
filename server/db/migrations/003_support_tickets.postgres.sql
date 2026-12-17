-- Support & ticketing (PostgreSQL). Same shape as the SQLite file; TIMESTAMPTZ for times.
CREATE TABLE support_teams (
    id          TEXT PRIMARY KEY,
    name        TEXT NOT NULL,
    kind        TEXT NOT NULL CHECK (kind IN ('central','site')),
    tier        INTEGER CHECK (tier IN (1,2,3)),
    property_id TEXT REFERENCES properties(id),
    CHECK ((kind = 'central' AND tier IS NOT NULL AND property_id IS NULL)
        OR (kind = 'site'    AND tier IS NULL     AND property_id IS NOT NULL))
);
CREATE TABLE team_members (
    team_id  TEXT NOT NULL REFERENCES support_teams(id),
    user_id  TEXT NOT NULL REFERENCES users(id),
    is_lead  INTEGER NOT NULL DEFAULT 0 CHECK (is_lead IN (0,1)),
    PRIMARY KEY (team_id, user_id)
);
CREATE INDEX idx_team_members_user ON team_members(user_id);
CREATE TABLE sla_policies (
    priority          TEXT PRIMARY KEY CHECK (priority IN ('P1','P2','P3','P4')),
    response_minutes  INTEGER NOT NULL CHECK (response_minutes > 0),
    resolve_minutes   INTEGER NOT NULL CHECK (resolve_minutes > 0)
);
CREATE TABLE counters (
    name   TEXT PRIMARY KEY,
    value  BIGINT NOT NULL
);
CREATE TABLE tickets (
    id               TEXT PRIMARY KEY,
    number           TEXT NOT NULL UNIQUE,
    property_id      TEXT NOT NULL REFERENCES properties(id),
    room_id          TEXT REFERENCES rooms(id),
    category         TEXT NOT NULL CHECK (category IN ('network','power','payments','tv_media','cctv','access','other')),
    title            TEXT NOT NULL,
    description      TEXT NOT NULL DEFAULT '',
    priority         TEXT NOT NULL REFERENCES sla_policies(priority),
    status           TEXT NOT NULL CHECK (status IN ('new','assigned','in_progress','pending_customer','resolved','closed','cancelled')),
    channel          TEXT NOT NULL CHECK (channel IN ('app','phone','email','monitoring')),
    requester_id     TEXT REFERENCES users(id),
    team_id          TEXT NOT NULL REFERENCES support_teams(id),
    assignee_id      TEXT REFERENCES users(id),
    tier             INTEGER NOT NULL DEFAULT 1 CHECK (tier IN (1,2,3)),
    response_due     TIMESTAMPTZ NOT NULL,
    resolve_due      TIMESTAMPTZ NOT NULL,
    first_response_at TIMESTAMPTZ,
    paused_at        TIMESTAMPTZ,
    response_breached INTEGER NOT NULL DEFAULT 0 CHECK (response_breached IN (0,1)),
    resolve_breached  INTEGER NOT NULL DEFAULT 0 CHECK (resolve_breached IN (0,1)),
    resolve_warned    INTEGER NOT NULL DEFAULT 0 CHECK (resolve_warned IN (0,1)),
    resolution_code  TEXT CHECK (resolution_code IS NULL OR resolution_code IN
                       ('fixed','workaround','no_fault_found','duplicate','customer_action','hardware_replaced','config_change','third_party_isp')),
    created_at       TIMESTAMPTZ NOT NULL,
    updated_at       TIMESTAMPTZ NOT NULL,
    resolved_at      TIMESTAMPTZ,
    closed_at        TIMESTAMPTZ,
    CHECK (status NOT IN ('resolved','closed') OR resolution_code IS NOT NULL)
);
CREATE INDEX idx_tickets_property ON tickets(property_id, status);
CREATE INDEX idx_tickets_team     ON tickets(team_id, status);
CREATE INDEX idx_tickets_assignee ON tickets(assignee_id, status);
CREATE TABLE ticket_events (
    id          TEXT PRIMARY KEY,
    ticket_id   TEXT NOT NULL REFERENCES tickets(id),
    actor_id    TEXT REFERENCES users(id),
    type        TEXT NOT NULL CHECK (type IN ('created','assigned','status_change','escalated','comment','internal_note','sla_warning','sla_breach','reopened','auto_closed')),
    visibility  TEXT NOT NULL CHECK (visibility IN ('public','internal')),
    body        TEXT NOT NULL DEFAULT '',
    meta        JSONB NOT NULL DEFAULT '{}'::jsonb,
    created_at  TIMESTAMPTZ NOT NULL
);
CREATE INDEX idx_ticket_events_ticket ON ticket_events(ticket_id, created_at);

CREATE FUNCTION maiki_append_only() RETURNS trigger AS $$
BEGIN RAISE EXCEPTION '% is append-only', TG_TABLE_NAME; END;
$$ LANGUAGE plpgsql;
CREATE TRIGGER ticket_events_append_only BEFORE UPDATE OR DELETE ON ticket_events
  FOR EACH ROW EXECUTE FUNCTION maiki_append_only();
CREATE TRIGGER audit_log_append_only BEFORE UPDATE OR DELETE ON audit_log
  FOR EACH ROW EXECUTE FUNCTION maiki_append_only();
