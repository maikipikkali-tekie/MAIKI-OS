-- Maiki Energy: solar, battery, inverter, generator and grid, plus the property's loads (smart devices that can be
-- switched or shed), each room's power use and energy saver, readings every 10 minutes, daily totals and events.
-- Every row belongs to a property and obeys row-level security like the rest.
CREATE TABLE energy_settings (
    property_id           TEXT PRIMARY KEY REFERENCES properties(id),
    tariff_kes_kwh        NUMERIC NOT NULL DEFAULT 28,
    export_kes_kwh        NUMERIC NOT NULL DEFAULT 0,
    diesel_kes_litre      NUMERIC NOT NULL DEFAULT 180,
    gen_litres_per_kwh    NUMERIC NOT NULL DEFAULT 0.3,
    battery_reserve_pct   INTEGER NOT NULL DEFAULT 40 CHECK (battery_reserve_pct BETWEEN 5 AND 90),
    shed_at_pct           INTEGER NOT NULL DEFAULT 35 CHECK (shed_at_pct BETWEEN 5 AND 95),
    gen_start_pct         INTEGER NOT NULL DEFAULT 20 CHECK (gen_start_pct BETWEEN 5 AND 90),
    grid_co2_kg_kwh       NUMERIC NOT NULL DEFAULT 0.47,
    grid_renewable_pct    INTEGER NOT NULL DEFAULT 90 CHECK (grid_renewable_pct BETWEEN 0 AND 100),
    export_allowed        INTEGER NOT NULL DEFAULT 0,
    panels_cleaned_on     TEXT,
    updated_at            TEXT NOT NULL,
    updated_by            TEXT
);
CREATE TABLE energy_assets (
    id              TEXT PRIMARY KEY,
    property_id     TEXT NOT NULL REFERENCES properties(id),
    kind            TEXT NOT NULL CHECK (kind IN ('solar_array','battery','inverter','generator','grid','ev_charger','solar_water_heater','meter')),
    name            TEXT NOT NULL,
    make            TEXT NOT NULL DEFAULT '',
    model           TEXT NOT NULL DEFAULT '',
    capacity        NUMERIC NOT NULL CHECK (capacity >= 0),
    quantity        INTEGER NOT NULL DEFAULT 1 CHECK (quantity BETWEEN 1 AND 10000),
    serial          TEXT NOT NULL DEFAULT '',
    installed_on    TEXT,
    warranty_until  TEXT,
    status          TEXT NOT NULL DEFAULT 'ok' CHECK (status IN ('ok','warning','fault','offline')),
    notes           TEXT NOT NULL DEFAULT '',
    created_at      TEXT NOT NULL,
    removed_at      TEXT
);
CREATE INDEX idx_energy_assets_property ON energy_assets(property_id, kind);
CREATE TABLE energy_loads (
    id            TEXT PRIMARY KEY,
    property_id   TEXT NOT NULL REFERENCES properties(id),
    name          TEXT NOT NULL,
    kind          TEXT NOT NULL CHECK (kind IN ('kitchen','laundry','pool_pump','water_heating','hvac','lighting','lifts','ev_charging','water_pumps','it_security','other')),
    rated_kw      NUMERIC NOT NULL CHECK (rated_kw >= 0),
    priority      TEXT NOT NULL CHECK (priority IN ('essential','comfort','deferrable')),
    smart         INTEGER NOT NULL DEFAULT 0,
    is_on         INTEGER NOT NULL DEFAULT 1,
    shed          INTEGER NOT NULL DEFAULT 0,
    updated_at    TEXT NOT NULL,
    updated_by    TEXT,
    removed_at    TEXT
);
CREATE INDEX idx_energy_loads_property ON energy_loads(property_id);
CREATE TABLE room_energy (
    room_id       TEXT PRIMARY KEY REFERENCES rooms(id),
    property_id   TEXT NOT NULL REFERENCES properties(id),
    saver_on      INTEGER NOT NULL DEFAULT 0,
    kw_now        NUMERIC NOT NULL DEFAULT 0,
    kwh_today     NUMERIC NOT NULL DEFAULT 0,
    day           TEXT,
    updated_at    TEXT,
    updated_by    TEXT
);
CREATE INDEX idx_room_energy_property ON room_energy(property_id);
CREATE TABLE energy_readings (
    id              TEXT PRIMARY KEY,
    property_id     TEXT NOT NULL REFERENCES properties(id),
    at              TEXT NOT NULL,
    solar_kw        NUMERIC NOT NULL,
    load_kw         NUMERIC NOT NULL,
    battery_kw      NUMERIC NOT NULL,
    soc_pct         NUMERIC NOT NULL,
    grid_kw         NUMERIC NOT NULL,
    gen_kw          NUMERIC NOT NULL,
    grid_up         INTEGER NOT NULL,
    curtailed_kw    NUMERIC NOT NULL DEFAULT 0,
    unserved_kw     NUMERIC NOT NULL DEFAULT 0,
    inverter_temp_c NUMERIC NOT NULL,
    battery_temp_c  NUMERIC NOT NULL,
    shed_kw         NUMERIC NOT NULL DEFAULT 0
);
CREATE UNIQUE INDEX idx_energy_readings_at ON energy_readings(property_id, at);
CREATE TABLE energy_days (
    property_id     TEXT NOT NULL REFERENCES properties(id),
    day             TEXT NOT NULL,
    solar_kwh       NUMERIC NOT NULL DEFAULT 0,
    load_kwh        NUMERIC NOT NULL DEFAULT 0,
    grid_in_kwh     NUMERIC NOT NULL DEFAULT 0,
    grid_out_kwh    NUMERIC NOT NULL DEFAULT 0,
    gen_kwh         NUMERIC NOT NULL DEFAULT 0,
    gen_litres      NUMERIC NOT NULL DEFAULT 0,
    gen_minutes     INTEGER NOT NULL DEFAULT 0,
    batt_in_kwh     NUMERIC NOT NULL DEFAULT 0,
    batt_out_kwh    NUMERIC NOT NULL DEFAULT 0,
    curtailed_kwh   NUMERIC NOT NULL DEFAULT 0,
    unserved_kwh    NUMERIC NOT NULL DEFAULT 0,
    outage_minutes  INTEGER NOT NULL DEFAULT 0,
    peak_kw         NUMERIC NOT NULL DEFAULT 0,
    min_soc         NUMERIC NOT NULL DEFAULT 100,
    expected_solar_kwh NUMERIC NOT NULL DEFAULT 0,
    solar_to_load_kwh  NUMERIC NOT NULL DEFAULT 0,
    batt_to_load_kwh   NUMERIC NOT NULL DEFAULT 0,
    gen_to_load_kwh    NUMERIC NOT NULL DEFAULT 0,
    gen_to_batt_kwh    NUMERIC NOT NULL DEFAULT 0,
    grid_to_batt_kwh   NUMERIC NOT NULL DEFAULT 0,
    PRIMARY KEY (property_id, day)
);
CREATE TABLE energy_events (
    id            TEXT PRIMARY KEY,
    property_id   TEXT NOT NULL REFERENCES properties(id),
    at            TEXT NOT NULL,
    kind          TEXT NOT NULL,
    detail        TEXT NOT NULL DEFAULT '',
    actor         TEXT
);
CREATE INDEX idx_energy_events_property ON energy_events(property_id, at);
CREATE TRIGGER rls_energy_settings_ins BEFORE INSERT ON energy_settings WHEN NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_energy_settings_upd BEFORE UPDATE ON energy_settings WHEN NOT maiki_can(OLD.property_id) OR NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_energy_settings_del BEFORE DELETE ON energy_settings WHEN NOT maiki_can(OLD.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_energy_assets_ins BEFORE INSERT ON energy_assets WHEN NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_energy_assets_upd BEFORE UPDATE ON energy_assets WHEN NOT maiki_can(OLD.property_id) OR NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_energy_assets_del BEFORE DELETE ON energy_assets WHEN NOT maiki_can(OLD.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_energy_loads_ins BEFORE INSERT ON energy_loads WHEN NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_energy_loads_upd BEFORE UPDATE ON energy_loads WHEN NOT maiki_can(OLD.property_id) OR NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_energy_loads_del BEFORE DELETE ON energy_loads WHEN NOT maiki_can(OLD.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_room_energy_ins BEFORE INSERT ON room_energy WHEN NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_room_energy_upd BEFORE UPDATE ON room_energy WHEN NOT maiki_can(OLD.property_id) OR NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_room_energy_del BEFORE DELETE ON room_energy WHEN NOT maiki_can(OLD.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_energy_readings_ins BEFORE INSERT ON energy_readings WHEN NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_energy_readings_upd BEFORE UPDATE ON energy_readings WHEN NOT maiki_can(OLD.property_id) OR NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_energy_readings_del BEFORE DELETE ON energy_readings WHEN NOT maiki_can(OLD.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_energy_days_ins BEFORE INSERT ON energy_days WHEN NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_energy_days_upd BEFORE UPDATE ON energy_days WHEN NOT maiki_can(OLD.property_id) OR NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_energy_days_del BEFORE DELETE ON energy_days WHEN NOT maiki_can(OLD.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_energy_events_ins BEFORE INSERT ON energy_events WHEN NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_energy_events_upd BEFORE UPDATE ON energy_events WHEN NOT maiki_can(OLD.property_id) OR NOT maiki_can(NEW.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
CREATE TRIGGER rls_energy_events_del BEFORE DELETE ON energy_events WHEN NOT maiki_can(OLD.property_id) BEGIN SELECT RAISE(ABORT, 'rls_denied'); END;
