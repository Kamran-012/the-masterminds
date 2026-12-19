/* Document checker: validation rules for driver applications, with an optional
 * local OCR hook (disabled unless a loopback OCR endpoint is configured). */

const VEHICLES = ["Bike", "Auto / E-rickshaw", "Car"];
const PLANS = ["demo_free", "bike_daily", "bike_weekly", "bike_monthly", "car_daily", "car_monthly", "car_yearly"];
const MAX_QR_BYTES = 400 * 1024;
const QR_RE = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/=\s]+)$/i;

/** Nepali licence numbers look like 01-02-03456789 or 0102-03456789. */
const LICENCE_RE = /^\d{2,4}[-\s]?\d{1,3}[-\s]?\d{5,8}$/;
/** Number plates: BA 1 PA 1234, KO 2 KHA 4567, or the older BA-1-PA-123-456. */
const PLATE_RE = /^[A-Z]{2,3}[\s-]?\d{1,2}[\s-]?[A-Z]{1,3}[\s-]?\d{3,4}([\s-]?\d{1,3})?$/i;

function dataUrlBytes(value) {
  const match = QR_RE.exec(String(value || "").trim());
  if (!match) return -1;
  return Math.floor((match[2].replace(/\s/g, "").length * 3) / 4);
}

/**
 * @param application { name, phone, license, vehicle, vehicleNumber, vehicleModel,
 *                      vehicleColor, qrImage, subscriptionPlan }
 * @param ocr optional { text, confidence } from a local OCR pass
 */
function checkApplication(application = {}, { ocr = null } = {}) {
  const errors = [];
  const warnings = [];
  const add = (field, message) => errors.push({ field, message });

  if (String(application.name || "").trim().length < 2) add("name", "Enter the driver's full name.");
  if (!/^\+?[0-9 ()-]{7,20}$/.test(String(application.phone || ""))) add("phone", "Enter a valid contact number.");

  const licence = String(application.license || "").replace(/\s+/g, " ").trim();
  if (!licence) add("license", "Licence number is required.");
  else if (!LICENCE_RE.test(licence)) add("license", "Licence number format looks wrong (expected e.g. 01-02-03456789).");

  if (!VEHICLES.includes(String(application.vehicle || ""))) add("vehicle", "Choose Bike, Auto / E-rickshaw or Car.");

  const plate = String(application.vehicleNumber || "").replace(/\s+/g, " ").trim();
  if (!plate) add("vehicleNumber", "Vehicle number plate is required.");
  else if (!PLATE_RE.test(plate)) add("vehicleNumber", "Number plate format looks wrong (expected e.g. BA 1 PA 1234).");

  if (String(application.vehicleModel || "").trim().length < 2) add("vehicleModel", "Vehicle model is required.");
  if (String(application.vehicleColor || "").trim().length < 2) add("vehicleColor", "Vehicle colour is required.");

  const plan = String(application.subscriptionPlan || "demo_free");
  if (!PLANS.includes(plan)) add("subscriptionPlan", "Choose a valid subscription plan.");

  const qr = String(application.qrImage || "").trim();
  if (!qr) warnings.push({ field: "qrImage", message: "Payment QR image is missing; the application can still be reviewed." });
  else {
    const bytes = dataUrlBytes(qr);
    if (bytes < 0) add("qrImage", "QR image must be a PNG, JPEG or WebP data URL.");
    else if (bytes > MAX_QR_BYTES) add("qrImage", `QR image is ${Math.round(bytes / 1024)} KB; keep it under ${MAX_QR_BYTES / 1024} KB.`);
  }

  if (String(application.vehicle || "") === "Car" && plan.startsWith("bike_")) {
    add("subscriptionPlan", "Bike plans cannot be used with a car.");
  }

  if (ocr && Number(ocr.confidence) >= 0.5 && licence) {
    const digits = licence.replace(/\D/g, "");
    if (digits && !String(ocr.text || "").replace(/\D/g, "").includes(digits)) {
      warnings.push({ field: "license", message: "The licence number was not found in the uploaded document." });
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    warnings,
    checkedAt: new Date().toISOString(),
    ocr: ocr ? { used: true, confidence: Number(ocr.confidence) || 0 } : { used: false }
  };
}

/** Licence in canonical form: digit groups joined by hyphens, e.g. 01-02-03456789. */
function normalizeLicence(value) {
  return String(value || "").trim().replace(/[\s-]+/g, "-");
}

/** Number plate in canonical form: upper case, single spaces, e.g. KO 1 PA 1234. */
function normalizePlate(value) {
  return String(value || "").toUpperCase().replace(/[\s-]+/g, " ").replace(/([A-Z])(\d)/g, "$1 $2").replace(/(\d)([A-Z])/g, "$1 $2").trim();
}

module.exports = { VEHICLES, PLANS, MAX_QR_BYTES, LICENCE_RE, PLATE_RE, dataUrlBytes, checkApplication, normalizeLicence, normalizePlate };
