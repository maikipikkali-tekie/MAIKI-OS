CREATE TABLE desk_requests(
 id TEXT PRIMARY KEY, property_id TEXT NOT NULL REFERENCES properties(id),
 stay_id TEXT NOT NULL REFERENCES room_stays(id), kind TEXT NOT NULL CHECK(kind IN ('extension','transfer','visitor')),
 detail TEXT NOT NULL, created_at TEXT NOT NULL,
 status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending','declined','handled','inside','left')),
 updated_by TEXT, updated_at TEXT, admitted_at TEXT, admitted_by TEXT
);
CREATE UNIQUE INDEX one_desk_request ON desk_requests(stay_id,kind) WHERE status IN ('pending','inside');
CREATE INDEX desk_queue ON desk_requests(property_id,status,created_at);
ALTER TABLE desk_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE desk_requests FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant ON desk_requests USING (maiki_can(property_id)) WITH CHECK (maiki_can(property_id));
