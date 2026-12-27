// Voice ordering: speech in (Web Speech API, en-IN so Hinglish works) and speech out
// (speechSynthesis reads Genie's replies while voice mode is on). Everything still goes
// through the normal chat turn, so guardrails and the "yes" confirmation are unchanged.
(() => {
  const Recognition = window.SpeechRecognition || window.webkitSpeechRecognition;
  const form = document.getElementById("composer");
  const input = document.getElementById("message");
  const row = form?.querySelector(".inputrow");
  if (!form || !input || !row) return;

  let speakReplies = false, listening = false, lastSpoken = "";

  const mic = document.createElement("button");
  mic.type = "button";
  mic.className = "mic-button";
  mic.setAttribute("aria-label", "Speak to Genie");
  mic.setAttribute("aria-pressed", "false");
  mic.title = Recognition ? "Speak your order (English or Hinglish)" : "Voice input isn’t supported in this browser";
  mic.append(document.createElement("span"));
  mic.disabled = !Recognition;
  if (!Recognition) mic.dataset.unavailable = "true";
  row.insertBefore(mic, row.querySelector("button[type=submit]"));

  const speaker = document.createElement("button");
  speaker.type = "button";
  speaker.className = "speaker-button";
  speaker.setAttribute("aria-pressed", "false");
  speaker.setAttribute("aria-label", "Read replies aloud");
  speaker.title = "Read Genie’s replies aloud";
  speaker.append(document.createElement("span"));
  speaker.disabled = !("speechSynthesis" in window);
  if (speaker.disabled) speaker.dataset.unavailable = "true";
  row.insertBefore(speaker, mic);
  speaker.onclick = () => {
    speakReplies = !speakReplies;
    speaker.setAttribute("aria-pressed", String(speakReplies));
    if (!speakReplies) speechSynthesis.cancel();
  };

  function speak(text) {
    if (!speakReplies || !text || text === lastSpoken) return;
    lastSpoken = text;
    speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text.replace(/₹/g, "rupees "));
    u.lang = "en-IN";
    u.rate = 1.05;
    speechSynthesis.speak(u);
  }

  // Speak each new Genie bubble once.
  const history = document.getElementById("history");
  new MutationObserver(() => {
    const bubbles = history.querySelectorAll(".bubble.assistant span");
    speak(bubbles[bubbles.length - 1]?.textContent ?? "");
  }).observe(history, { childList: true, subtree: true });

  if (!Recognition) return;
  const rec = new Recognition();
  rec.lang = "en-IN";
  rec.interimResults = true;
  rec.maxAlternatives = 1;
  rec.onresult = e => {
    const transcript = Array.from(e.results).map(r => r[0].transcript).join(" ").trim();
    input.value = transcript;
    if (e.results[e.results.length - 1].isFinal && transcript) {
      // Speaking implies the user wants spoken replies too.
      if (!speakReplies) speaker.click();
      form.requestSubmit();
    }
  };
  rec.onend = () => { listening = false; mic.classList.remove("is-listening"); mic.setAttribute("aria-pressed", "false"); };
  rec.onerror = e => {
    const status = document.getElementById("status");
    if (status && e.error !== "aborted" && e.error !== "no-speech") status.textContent = e.error === "not-allowed" ? "Microphone access was blocked." : "Voice input failed: " + e.error;
  };
  mic.onclick = () => {
    if (listening) { rec.stop(); return; }
    speechSynthesis.cancel();
    listening = true;
    mic.classList.add("is-listening");
    mic.setAttribute("aria-pressed", "true");
    try { rec.start(); }
    catch {
      rec.onend();
      document.getElementById("status").textContent = "Voice input couldn’t start. Try again or type your message.";
    }
  };
})();
