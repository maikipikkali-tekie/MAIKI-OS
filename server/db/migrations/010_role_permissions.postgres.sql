-- Roles & access: changes an admin made to a role's default permissions (lib/permissions.js holds the defaults).
-- Only differences from the default are stored; deleting every row means "all roles on their defaults".
CREATE TABLE role_permissions (
    role        TEXT NOT NULL,
    permission  TEXT NOT NULL,
    allowed     INTEGER NOT NULL,       -- 1 = granted, 0 = taken away
    updated_by  TEXT REFERENCES users(id),
    updated_at  TEXT NOT NULL,
    PRIMARY KEY (role, permission)
);
