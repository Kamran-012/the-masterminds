"use strict";

/* Nepali browser voice helper. It fills the existing booking form; the passenger
   still selects verified map suggestions and submits the normal ride request. */
(() => {
  const $ = id => document.getElementById(id);
  const SpeechRecognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  let recognition = null;
  let step = 0;
  let listening = false;
  let values = { pickup: "", destination: "", vehicle: "", payment: "" };

  const steps = [
    { key: "pickup", prompt: "तपाईंलाई कहाँबाट लिनुपर्ने हो? नजिकको ठाउँ वा चिनिने स्थान भन्नुहोस्।" },
    { key: "destination", prompt: "धन्यवाद। अब तपाईं कहाँ जान चाहनुहुन्छ?" },
    { key: "vehicle", prompt: "कुन सवारी चाहिन्छ? बाइक, अटो, वा कार भन्नुहोस्।" },
    { key: "payment", prompt: "भुक्तानी नगदबाट गर्नुहुन्छ कि डिजिटल माध्यमबाट?" }
  ];

  const panel = document.createElement("dialog");
  panel.className = "modal ride-options-modal";
  panel.id = "nepaliVoiceBooking";
  panel.setAttribute("aria-labelledby", "nepaliVoiceTitle");
  panel.innerHTML = `
    <form method="dialog" id="nepaliVoiceForm">
      <h2 id="nepaliVoiceTitle">नेपाली आवाजबाट राइड बुक गर्नुहोस्</h2>
      <p class="fine-print">GoRide ले तपाईंलाई एक–एक प्रश्न सोध्नेछ। माइक्रोफोन अनुमति आवश्यक छ।</p>
      <p id="nepaliVoicePrompt" role="status" aria-live="polite">सुरु गर्न तलको बटन थिच्नुहोस्।</p>
      <p id="nepaliVoiceTranscript" class="fine-print" aria-live="polite"></p>
      <label for="nepaliVoiceText">आवाज उपलब्ध नभए यहाँ लेख्नुहोस्</label>
      <input id="nepaliVoiceText" autocomplete="off" maxlength="180" placeholder="यहाँ आफ्नो जवाफ लेख्नुहोस्">
      <div class="button-row">
        <button type="button" class="secondary-btn" id="nepaliVoiceNext">जवाफ पठाउनुहोस्</button>
        <button type="button" class="primary-btn" id="nepaliVoiceStart">माइक सुरु गर्नुहोस्</button>
      </div>
      <p class="fine-print">स्थानहरू भरेपछि नक्साको सुझावबाट pickup र destination छान्नुहोस्। त्यसपछि सामान्य Request ride बटन थिचेर बुकिङ पक्का गर्नुहोस्।</p>
      <button type="button" class="text-btn" id="nepaliVoiceClose">बन्द गर्नुहोस्</button>
    </form>`;
  document.body.appendChild(panel);

  function say(message) {
    $("nepaliVoicePrompt").textContent = message;
    if (!("speechSynthesis" in window)) return;
    window.speechSynthesis.cancel();
    const utterance = new SpeechSynthesisUtterance(message);
    utterance.lang = "ne-NP";
    utterance.rate = 0.92;
    window.speechSynthesis.speak(utterance);
  }

  function setVehicle(value) {
    const select = $("vehicleType");
    const normalized = value === "अटो" ? "Auto" : value;
    if (!["Bike", "Auto", "Car"].includes(normalized)) return false;
    select.value = normalized;
    select.dispatchEvent(new Event("change", { bubbles: true }));
    const radio = document.querySelector('input[name="rideOption"][value="' + normalized + '"]');
    if (radio) radio.click();
    return true;
  }

  function setPayment(value) {
    const normalized = value === "नगद" ? "Cash" : value === "डिजिटल" ? "Digital payment" : value;
    if (!["Cash", "Digital payment"].includes(normalized)) return false;
    $("paymentMethod").value = normalized;
    $("paymentMethod").dispatchEvent(new Event("change", { bubbles: true }));
    const radio = document.querySelector('input[name="payOption"][value="' + normalized + '"]');
    if (radio) radio.checked = true;
    const action = $("paymentAction");
    if (action) {
      action.setAttribute("aria-label", "Payment, " + (normalized === "Cash" ? "Cash" : "Digital"));
      const label = action.querySelector("span");
      if (label) label.textContent = normalized === "Cash" ? "Cash" : "Digital";
    }
    return true;
  }

  function applyAnswer(answer) {
    const current = steps[step];
    const value = String(answer || "").trim();
    if (!value) {
      say("मैले जवाफ बुझिनँ। कृपया फेरि भन्नुहोस् वा लेख्नुहोस्।");
      return;
    }
    if (current.key === "pickup" || current.key === "destination") {
      values[current.key] = value;
      const input = $(current.key);
      input.value = value;
      input.dispatchEvent(new Event("input", { bubbles: true }));
      input.focus();
      $("nepaliVoiceTranscript").textContent = "बुझिएको: " + value + " — कृपया नक्साको सुझावबाट सही स्थान छान्नुहोस्।";
    } else if (current.key === "vehicle") {
      const lower = value.toLowerCase();
      const selected = /कार|car/.test(lower) ? "Car" : /अटो|auto|रिक्सा/.test(lower) ? "अटो" : /बाइक|bike|मोटरसाइकल/.test(lower) ? "Bike" : "";
      if (!selected || !setVehicle(selected)) {
        say("कृपया बाइक, अटो, वा कारमध्ये एउटा भन्नुहोस्।");
        return;
      }
      values.vehicle = selected;
    } else {
      const lower = value.toLowerCase();
      const selected = /डिजिटल|digital|online|qr/.test(lower) ? "डिजिटल" : /नगद|cash/.test(lower) ? "नगद" : "";
      if (!selected || !setPayment(selected)) {
        say("कृपया नगद वा डिजिटल भन्नुहोस्।");
        return;
      }
      values.payment = selected;
    }

    step += 1;
    if (step >= steps.length) {
      say("धन्यवाद। विवरणहरू राइड फारममा राखिएका छन्। pickup र destination का नक्सा सुझाव छानेर भाडा जाँच गर्नुहोस्, अनि Request ride थिच्नुहोस्।");
      $("nepaliVoiceStart").disabled = true;
      $("nepaliVoiceNext").disabled = true;
      return;
    }
    $("nepaliVoiceText").value = "";
    say(steps[step].prompt);
    if (SpeechRecognition) {
      window.setTimeout(startListening, 700);
    }
  }

  function startListening() {
    if (!SpeechRecognition || listening || step >= steps.length) {
      if (!SpeechRecognition) say("यो ब्राउजरमा आवाज पहिचान उपलब्ध छैन। कृपया जवाफ लेख्नुहोस्।");
      return;
    }
    try {
      recognition = new SpeechRecognition();
      recognition.lang = "ne-NP";
      recognition.continuous = false;
      recognition.interimResults = false;
      recognition.maxAlternatives = 1;
      recognition.onstart = () => { listening = true; $("nepaliVoiceStart").textContent = "सुन्दैछ…"; };
      recognition.onend = () => { listening = false; $("nepaliVoiceStart").textContent = "फेरि बोल्नुहोस्"; };
      recognition.onerror = event => {
        listening = false;
        $("nepaliVoiceStart").textContent = "फेरि बोल्नुहोस्";
        say(event.error === "not-allowed" ? "माइक्रोफोन अनुमति दिनुहोस्, वा जवाफ लेख्नुहोस्।" : "आवाज स्पष्ट आएन। फेरि प्रयास गर्नुहोस् वा लेख्नुहोस्।");
      };
      recognition.onresult = event => {
        const transcript = event.results?.[0]?.[0]?.transcript || "";
        $("nepaliVoiceText").value = transcript;
        $("nepaliVoiceTranscript").textContent = "तपाईंले भन्नुभयो: " + transcript;
        applyAnswer(transcript);
      };
      recognition.start();
    } catch {
      say("माइक सुरु हुन सकेन। कृपया जवाफ लेख्नुहोस्।");
    }
  }

  function startFlow() {
    step = 0;
    values = { pickup: "", destination: "", vehicle: "", payment: "" };
    $("nepaliVoiceText").value = "";
    $("nepaliVoiceTranscript").textContent = "";
    $("nepaliVoiceStart").disabled = false;
    $("nepaliVoiceNext").disabled = false;
    $("nepaliVoiceStart").textContent = "माइक सुरु गर्नुहोस्";
    say(steps[step].prompt);
    if (SpeechRecognition) window.setTimeout(startListening, 800);
  }

  const trigger = document.createElement("button");
  trigger.type = "button";
  trigger.className = "text-btn";
  trigger.textContent = "🎙 नेपाली आवाज";
  trigger.setAttribute("aria-haspopup", "dialog");
  trigger.addEventListener("click", () => {
    if (!$("bookingPanel") || $("bookingPanel").hidden) {
      $("planRide")?.click();
    }
    if (typeof panel.showModal === "function") panel.showModal();
    else panel.setAttribute("open", "");
    startFlow();
  });
  const askRide = $("askRide");
  if (askRide?.parentNode) askRide.parentNode.insertBefore(trigger, askRide);

  $("nepaliVoiceStart").addEventListener("click", startListening);
  $("nepaliVoiceNext").addEventListener("click", () => applyAnswer($("nepaliVoiceText").value));
  $("nepaliVoiceText").addEventListener("keydown", event => {
    if (event.key === "Enter") { event.preventDefault(); applyAnswer($("nepaliVoiceText").value); }
  });
  $("nepaliVoiceClose").addEventListener("click", () => {
    if (recognition && listening) recognition.stop();
    window.speechSynthesis?.cancel();
    panel.close();
  });
  panel.addEventListener("close", () => {
    if (recognition && listening) recognition.stop();
    window.speechSynthesis?.cancel();
  });
})();
