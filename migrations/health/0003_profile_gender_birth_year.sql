-- Basic profile: add gender and birth year for future BMR / TDEE calculation.
ALTER TABLE health_profiles ADD COLUMN gender TEXT;
ALTER TABLE health_profiles ADD COLUMN birth_year INTEGER;
