-- The language each person uses the apps in (English or Swahili). Guests choose on their own phone.
ALTER TABLE users ADD COLUMN lang TEXT NOT NULL DEFAULT 'en' CHECK (lang IN ('en','sw'));
