"use strict";
/* Driver SMS mode: an opt-in setting for drivers in areas with weak or no internet.
 * When it is on, ride offers are meant to reach the driver by SMS at sms_phone.
 * It is off by default and never changes the online app flow. This module only
 * validates the setting; sending offers and reading replies come later. */

const { normalizeNepalPhone } = require("./sms");

class SmsModeError extends Error {
  constructor(message) {
    super(message);
    this.status = 400;
  }
}

/** Reads { enabled, phone } from a request body.
 * enabled is required and must be a boolean.
 * phone is optional; when SMS mode is turned on without one, the stored number
 * is kept, or else the driver's account phone is used.
 * Returns { enabled, phone } where phone is a 10-digit number or null (keep what is stored). */
function readSmsModeUpdate(body = {}, { accountPhone = "", storedPhone = null } = {}) {
  if (typeof body.enabled !== "boolean") throw new SmsModeError("Say whether SMS mode is on or off.");
  const given = body.phone === undefined || body.phone === null ? "" : String(body.phone).trim();
  let phone = null;
  if (given) {
    try {
      phone = normalizeNepalPhone(given);
    } catch {
      throw new SmsModeError("Enter a valid 10-digit Nepali mobile number for SMS offers.");
    }
  }
  if (body.enabled && !phone) {
    const fallback = storedPhone || accountPhone;
    try {
      phone = normalizeNepalPhone(fallback);
    } catch {
      throw new SmsModeError("Add the mobile number that ride offers should be texted to.");
    }
  }
  return { enabled: body.enabled, phone };
}

module.exports = { readSmsModeUpdate, SmsModeError };
