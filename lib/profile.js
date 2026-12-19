/* Profile edits: display name and profile photo.
 * Photos are small square images the browser resizes before upload, stored as
 * data URLs on the user row (no separate file storage needed). */

const MAX_AVATAR_BYTES = 150 * 1024;
const AVATAR_RE = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=]+)$/;

class ProfileError extends Error {
  constructor(message) {
    super(message);
    this.status = 400;
  }
}

function cleanName(value) {
  const name = String(value ?? "").replace(/[\u0000-\u001f\u007f]/g, "").replace(/\s+/g, " ").trim();
  if (name.length < 2) throw new ProfileError("Enter your name (at least 2 characters).");
  if (name.length > 80) throw new ProfileError("Keep your name under 80 characters.");
  return name;
}

/** Returns a validated data URL, or null to remove the photo. */
function cleanAvatar(value) {
  if (value === null || value === "") return null;
  const text = String(value).trim();
  const match = AVATAR_RE.exec(text);
  if (!match) throw new ProfileError("Profile photo must be a PNG, JPEG or WebP image.");
  const bytes = Math.floor((match[2].length * 3) / 4) - (match[2].endsWith("==") ? 2 : match[2].endsWith("=") ? 1 : 0);
  if (bytes > MAX_AVATAR_BYTES) throw new ProfileError(`Profile photo is ${Math.round(bytes / 1024)} KB; keep it under ${MAX_AVATAR_BYTES / 1024} KB.`);
  return text;
}

/** Picks the fields present in the request; at least one is required. */
function readProfileUpdate(body = {}) {
  const update = {};
  if (Object.prototype.hasOwnProperty.call(body, "name")) update.name = cleanName(body.name);
  if (Object.prototype.hasOwnProperty.call(body, "avatar")) update.avatar = cleanAvatar(body.avatar);
  if (!Object.keys(update).length) throw new ProfileError("Nothing to update.");
  return update;
}

module.exports = { readProfileUpdate, cleanName, cleanAvatar, MAX_AVATAR_BYTES, ProfileError };
