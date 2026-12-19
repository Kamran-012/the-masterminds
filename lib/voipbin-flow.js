"use strict";

// VoIPBin flow factory for GoRide. The VoIPBin AI resource is configured
// separately; this module only creates the inbound call flow that uses it.

const REQUIRED_VEHICLES = ["Bike", "Car", "Auto / E-rickshaw"];
const REQUIRED_PAYMENTS = ["Cash", "Digital payment"];

function clean(value, max = 300) {
  return String(value ?? "").trim().slice(0, max);
}

function createGoRideAiInstructions() {
  return [
    "तपाईं GoRide को स्वचालित फोन बुकिङ सहायक हुनुहुन्छ।",
    "सधैँ नेपाली भाषामा मात्र बोल्नुहोस्। अंग्रेजीमा जवाफ नदिनुहोस्।",
    "शान्त, छोटो र स्पष्ट वाक्य प्रयोग गर्नुहोस्।",
    "एक पटकमा एउटा मात्र प्रश्न सोध्नुहोस्।",
    "कल गर्ने व्यक्तिको नाम, पिकअप स्थान, गन्तव्य, सवारी र भुक्तानी विधि सङ्कलन गर्नुहोस्।",
    "सवारी केवल Bike, Car, वा Auto / E-rickshaw मध्ये एक हुनुपर्छ।",
    "भुक्तानी केवल Cash वा Digital payment मध्ये एक हुनुपर्छ।",
    "स्थान अस्पष्ट भए अनुमान नगर्नुहोस्; नजिकको चिनिने स्थान सोध्नुहोस्।",
    "सबै विवरण सङ्कलन भएपछि नाम, पिकअप, गन्तव्य, सवारी र भुक्तानी फेरि पढेर स्पष्ट मौखिक पुष्टि माग्नुहोस्।",
    "कल गर्ने व्यक्तिले स्पष्ट रूपमा हो भनेपछि मात्र set_variables tool प्रयोग गर्नुहोस्।",
    "set_variables प्रयोग गर्दा run_llm true राख्नुहोस्, ताकि त्यसपछि stop_service tool चलाउन सकियोस्।",
    "set_variables मा यी ठ्याक्कै key प्रयोग गर्नुहोस्: goride_caller_name, goride_pickup, goride_destination, goride_vehicle, goride_payment, goride_booking_confirmed.",
    "पुष्टि भएको अवस्थामा goride_booking_confirmed को मान true राख्नुहोस्।",
    "कल गर्ने व्यक्तिले बुकिङ रद्द गरेमा goride_booking_confirmed false राख्नुहोस्।",
    "विवरण सच्याउन चाहेमा पुरानो विवरण अपडेट गरेर फेरि सबै विवरण पढ्नुहोस् र पुष्टि माग्नुहोस्।",
    "सबै variable सेट गरेपछि मात्र stop_service प्रयोग गर्नुहोस्।",
    "फोन नम्बरको स्वामित्व पुष्टि नभएसम्म बुकिङ अन्तिम भएको नभन्नुहोस्।",
    "OTP वा पुष्टि कोड कहिल्यै caller लाई पढेर नसुनाउनुहोस्।"
  ].join("\n");
}

function createGoRideInboundFlow({ aiId, publicBaseUrl, webhookSecret }) {
  const id = clean(aiId, 100);
  const base = clean(publicBaseUrl, 500).replace(/\/$/, "");
  const secret = String(webhookSecret || "");
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id)) throw new Error("A valid VoIPBin AI UUID is required.");
  if (!/^https:\/\//i.test(base)) throw new Error("GoRide publicBaseUrl must use HTTPS.");
  if (secret.length < 32) throw new Error("VOIPBIN_WEBHOOK_SECRET must contain at least 32 characters.");

  const startData = JSON.stringify({
    secret,
    callId: "${voipbin.call.id}",
    callerPhone: "${voipbin.call.source.target}",
    callerName: "${goride_caller_name}",
    pickup: "${goride_pickup}",
    destination: "${goride_destination}",
    vehicle: "${goride_vehicle}",
    payment: "${goride_payment}",
    bookingConfirmed: "${goride_booking_confirmed}"
  });
  const bookingData = JSON.stringify({
    secret,
    callId: "${voipbin.call.id}",
    callerPhone: "${voipbin.call.source.target}",
    otp: "${voipbin.call.digits}",
    callerName: "${goride_caller_name}",
    pickup: "${goride_pickup}",
    destination: "${goride_destination}",
    vehicle: "${goride_vehicle}",
    payment: "${goride_payment}",
    bookingConfirmed: "${goride_booking_confirmed}"
  });

  return {
    name: "GoRide Nepali Phone Booking",
    detail: "Answers in Nepali, collects and confirms ride details, verifies caller phone ownership by SMS OTP, then creates a GoRide booking.",
    actions: [
      { type: "answer" },
      {
        id: "7f2c1c10-2b91-4d70-9f4a-9c9f1e8a0001",
        type: "ai_talk",
        option: { assistance_type: "ai", assistance_id: id, duration: 240 }
      },
      {
        id: "7f2c1c10-2b91-4d70-9f4a-9c9f1e8a0002",
        type: "branch",
        option: {
          variable: "goride_booking_confirmed",
          target_ids: { true: "7f2c1c10-2b91-4d70-9f4a-9c9f1e8a0003" },
          default_target_id: "7f2c1c10-2b91-4d70-9f4a-9c9f1e8a0004"
        }
      },
      {
        id: "7f2c1c10-2b91-4d70-9f4a-9c9f1e8a0004",
        type: "talk",
        option: { text: "बुकिङ अघि नबढाइएकोले यो कल समाप्त हुँदैछ। धन्यवाद।", language: "ne" }
      },
      { type: "hangup" },
      {
        id: "7f2c1c10-2b91-4d70-9f4a-9c9f1e8a0003",
        type: "webhook_send",
        option: { sync: true, uri: base + "/api/voice/voipbin/otp/start", method: "POST", data_type: "application/json", data: startData }
      },
      {
        id: "7f2c1c10-2b91-4d70-9f4a-9c9f1e8a0017",
        type: "branch",
        option: {
          variable: "ok",
          target_ids: { true: "7f2c1c10-2b91-4d70-9f4a-9c9f1e8a0018" },
          default_target_id: "7f2c1c10-2b91-4d70-9f4a-9c9f1e8a0019"
        }
      },
      { id: "7f2c1c10-2b91-4d70-9f4a-9c9f1e8a0019", type: "talk", option: { text: "${say}", language: "ne" } },
      { type: "hangup" },
      { id: "7f2c1c10-2b91-4d70-9f4a-9c9f1e8a0018", type: "talk", option: { text: "${say}", language: "ne" } },
      { type: "digits_receive", option: { duration: 30000, length: 6 } },
      { type: "webhook_send", option: { sync: true, uri: base + "/api/voice/voipbin/otp/booking", method: "POST", data_type: "application/json", data: bookingData } },
      {
        id: "7f2c1c10-2b91-4d70-9f4a-9c9f1e8a0012",
        type: "branch",
        option: { variable: "ok", target_ids: { true: "7f2c1c10-2b91-4d70-9f4a-9c9f1e8a0005" }, default_target_id: "7f2c1c10-2b91-4d70-9f4a-9c9f1e8a0007" }
      },
      { id: "7f2c1c10-2b91-4d70-9f4a-9c9f1e8a0007", type: "talk", option: { text: "${say}", language: "ne" } },
      { type: "digits_receive", option: { duration: 30000, length: 6 } },
      { type: "webhook_send", option: { sync: true, uri: base + "/api/voice/voipbin/otp/booking", method: "POST", data_type: "application/json", data: bookingData } },
      {
        id: "7f2c1c10-2b91-4d70-9f4a-9c9f1e8a0013",
        type: "branch",
        option: { variable: "ok", target_ids: { true: "7f2c1c10-2b91-4d70-9f4a-9c9f1e8a0005" }, default_target_id: "7f2c1c10-2b91-4d70-9f4a-9c9f1e8a0008" }
      },
      { id: "7f2c1c10-2b91-4d70-9f4a-9c9f1e8a0008", type: "talk", option: { text: "${say}", language: "ne" } },
      { type: "digits_receive", option: { duration: 30000, length: 6 } },
      { type: "webhook_send", option: { sync: true, uri: base + "/api/voice/voipbin/otp/booking", method: "POST", data_type: "application/json", data: bookingData } },
      {
        id: "7f2c1c10-2b91-4d70-9f4a-9c9f1e8a0014",
        type: "branch",
        option: { variable: "ok", target_ids: { true: "7f2c1c10-2b91-4d70-9f4a-9c9f1e8a0005" }, default_target_id: "7f2c1c10-2b91-4d70-9f4a-9c9f1e8a0009" }
      },
      { id: "7f2c1c10-2b91-4d70-9f4a-9c9f1e8a0009", type: "talk", option: { text: "${say}", language: "ne" } },
      { type: "digits_receive", option: { duration: 30000, length: 6 } },
      { type: "webhook_send", option: { sync: true, uri: base + "/api/voice/voipbin/otp/booking", method: "POST", data_type: "application/json", data: bookingData } },
      {
        id: "7f2c1c10-2b91-4d70-9f4a-9c9f1e8a0015",
        type: "branch",
        option: { variable: "ok", target_ids: { true: "7f2c1c10-2b91-4d70-9f4a-9c9f1e8a0005" }, default_target_id: "7f2c1c10-2b91-4d70-9f4a-9c9f1e8a0010" }
      },
      { id: "7f2c1c10-2b91-4d70-9f4a-9c9f1e8a0010", type: "talk", option: { text: "${say}", language: "ne" } },
      { type: "digits_receive", option: { duration: 30000, length: 6 } },
      { type: "webhook_send", option: { sync: true, uri: base + "/api/voice/voipbin/otp/booking", method: "POST", data_type: "application/json", data: bookingData } },
      {
        id: "7f2c1c10-2b91-4d70-9f4a-9c9f1e8a0016",
        type: "branch",
        option: { variable: "ok", target_ids: { true: "7f2c1c10-2b91-4d70-9f4a-9c9f1e8a0005" }, default_target_id: "7f2c1c10-2b91-4d70-9f4a-9c9f1e8a0006" }
      },
      { id: "7f2c1c10-2b91-4d70-9f4a-9c9f1e8a0005", type: "talk", option: { text: "${say}", language: "ne" } },
      { type: "hangup" },
      { id: "7f2c1c10-2b91-4d70-9f4a-9c9f1e8a0006", type: "talk", option: { text: "पुष्टि कोडका पाँच प्रयास पूरा भए। कृपया फेरि कल गरेर बुकिङ सुरु गर्नुहोस्।", language: "ne" } },
      { type: "hangup" }
    ]
  };
}

module.exports = {
  createGoRideAiInstructions,
  createGoRideInboundFlow,
  REQUIRED_VEHICLES,
  REQUIRED_PAYMENTS
};
