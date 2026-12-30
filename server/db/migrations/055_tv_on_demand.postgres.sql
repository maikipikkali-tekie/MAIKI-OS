-- Films on demand on room TVs: the guest picks a film or an episode and it starts from the beginning, just for them.
-- Off until the property switches it on (the films must be licensed for it). A property can hold back titles above
-- an age rating, and staff can keep any single title off the on-demand list.
ALTER TABLE media_settings ADD COLUMN IF NOT EXISTS on_demand INTEGER NOT NULL DEFAULT 0 CHECK (on_demand IN (0,1));
ALTER TABLE media_settings ADD COLUMN IF NOT EXISTS on_demand_rating TEXT NOT NULL DEFAULT '16' CHECK (on_demand_rating IN ('all','pg','16','18'));
ALTER TABLE media_items ADD COLUMN IF NOT EXISTS on_demand INTEGER NOT NULL DEFAULT 1 CHECK (on_demand IN (0,1));
