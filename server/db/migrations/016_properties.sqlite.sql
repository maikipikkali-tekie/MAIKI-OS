-- Properties get the details a super admin needs to tell them apart and set them up.
ALTER TABLE properties ADD COLUMN kind TEXT NOT NULL DEFAULT 'residence' CHECK (kind IN ('hotel','serviced_apartments','residence','guest_house','hostel','office','estate'));
ALTER TABLE properties ADD COLUMN city TEXT NOT NULL DEFAULT '';
ALTER TABLE properties ADD COLUMN address TEXT NOT NULL DEFAULT '';
ALTER TABLE properties ADD COLUMN phone TEXT;
ALTER TABLE properties ADD COLUMN created_by TEXT REFERENCES users(id);
UPDATE properties SET kind = 'serviced_apartments', city = 'Nairobi', address = 'Kilimani' WHERE id = 'prop_kilimani';
