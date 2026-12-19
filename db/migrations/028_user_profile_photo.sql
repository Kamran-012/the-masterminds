-- Profile photo chosen by the user: a small square image the browser resizes
-- before upload, stored as a data URL (about 150 KB at most).
ALTER TABLE users ADD COLUMN IF NOT EXISTS avatar text;

ALTER TABLE users DROP CONSTRAINT IF EXISTS users_avatar_format;
ALTER TABLE users ADD CONSTRAINT users_avatar_format CHECK (
  avatar IS NULL
  OR (avatar ~ '^data:image/(png|jpeg|webp);base64,[A-Za-z0-9+/=]+$' AND length(avatar) <= 210000)
);
