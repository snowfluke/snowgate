// @ts-check
// Runs on AI Studio's speech page. It takes the next clip that `snowgate
// speak` asked for and fills in its text, voice and style. It clicks Run only
// for a clip that the person said yes to (autoRun), one time: they typed it in
// the terminal, or clicked "Run all" here while it waited. For any other
// clip the person clicks Run. It then gives the finished audio to
// Snowgate, which saves the file.
//
// The hooks were read from the page on 2026-12-21. Two of them fail without
// any error, so both are read back from the page after filling:
//   style  counts only after Enter; before that the box shows the text but AI Studio does not send it
//   voice  stays from the last clip, as the style does
(() => {
  const { PANEL, PageStuck, LOAD_MS, ask, wait, waitFor, button, title, paragraph } = SnowgatePage;
  const BLOCK = "ms-speech-block";
  const TEXT = 'textarea[aria-label="Speech block text"]';
  const STYLE_CHIP = "ms-voice-style-dropdown button";
  const VOICE_LABEL = ".voice-chip-label";
  const NO_STYLE = "Style";
  const STYLE_FIELD = '.cdk-overlay-container textarea[aria-label="Describe the voice style"]';
  const VOICE_SEARCH = 'input[aria-label="Search voices"]';
  const POLL_MS = 2000;
  const RETYPE_GAP_MS = 400;
  const CLOSED_MS = 300;
  const RUN_BUTTON = "ms-audio-footer ms-run-button button";
  // AI Studio refuses every clip with this after its page was open for some
  // time. Only loading the page again without the cache helps (seen 2026-12-21).
  const STALE_PAGE = /permission denied/i;

  /** @typedef {import("./types").SpeechJob} SpeechJob */
  // asking: the page holds the person's own text, so they decide first.
  // stuck: the page did not load something; the clip still waits, for a reload or a skip.
  // ended: the panel shows how the last clip ended, until the next one comes.
  /** @typedef {{ phase: "none" } | { phase: "asking" | "filling" | "sending" | "stuck", job: SpeechJob } | { phase: "watching", job: SpeechJob, watch: import("./types").Watch } | { phase: "ended", job: SpeechJob }} Current */
  /** @type {Current} */
  let current = { phase: "none" };
  /** @type {string | null} */
  let lastFilled = null;
  /** @type {string[]} the clips that wait, this one included, as the panel shows them */
  let waiting = [];
  // Told to Snowgate when AI Studio refuses a clip, to learn whether the number
  // of clips or the age of the page brings the refusal.
  let madeOnThisPage = 0;
  /** @type {HTMLElement | null} */
  let panel = null;
  // AI Studio's reason for the last failure. Its message closes by itself
  // before the player is gone long enough to call the clip stopped, so it is kept.
  let reason = "";

  const onSpeechPage = () => SnowgateSpeech.isSpeechPage(location.pathname);
  const blocks = () => [...document.querySelectorAll(BLOCK)];
  /** @param {Element} block */
  const textField = (block) => /** @type {HTMLTextAreaElement | null} */ (block.querySelector(TEXT));
  const pageText = () => blocks().map((b) => textField(b)?.value ?? "").join("\n");
  /** @param {Element | undefined} block */
  const styleShown = (block) => block?.querySelector(`${STYLE_CHIP} .chip-label`)?.textContent?.trim() ?? "";
  // The chip reads "Speaker 1 - Kore".
  /** @param {Element | undefined} block */
  const chipParts = (block) => /^\D*(\d) - (.+)$/.exec(block?.querySelector(VOICE_LABEL)?.textContent?.trim() ?? "");
  /** @param {Element | undefined} block */
  const speakerShown = (block) => Number(chipParts(block)?.[1] ?? 0);
  /** @param {Element | undefined} block */
  const voiceShown = (block) => chipParts(block)?.[2] ?? "";
  const failureShown = () => /Failed to generate content: [^.]+\./.exec(document.querySelector(".cdk-overlay-container")?.textContent ?? "")?.[0] ?? "";
  // AI Studio plays every clip aloud while it makes it, and gives the audio only
  // after that. So the tab is muted, not the player stopped, from filling in until
  // the clip is there. Then Play on the page can be heard.
  /** @param {boolean} on */
  const sound = (on) => ask({ type: "sound", on }).catch((err) => console.warn("Snowgate could not change the tab's sound:", err));
  /** @param {string} file */
  const nameOf = (file) => file.split(/[\\/]/).pop() ?? file;

  /** @returns {import("./types").PlayerView} */
  function playerView() {
    const footer = document.querySelector("ms-audio-footer");
    return {
      busy: /\bStop\b/.test(footer?.querySelector("ms-run-button")?.textContent ?? ""),
      src: footer?.querySelector("audio")?.src ?? null,
      button: footer?.querySelector("ms-music-player button")?.getAttribute("aria-label") ?? null,
    };
  }

  /**
   * @param {string} heading
   * @param {string[]} lines
   * @param {HTMLButtonElement[]} [buttons]
   */
  function show(heading, lines, buttons = []) {
    panel?.remove();
    panel = document.createElement("div");
    panel.className = PANEL;
    panel.setAttribute("role", "status");
    panel.append(title(heading), ...lines.map(paragraph));
    if (buttons.length > 0) {
      const actions = document.createElement("div");
      actions.className = "snowgate-actions";
      actions.append(...buttons);
      panel.append(actions);
    }
    place();
  }

  // Under a single block, but above the blocks of a dialog, and in view while
  // the page scrolls: AI Studio scrolls to the last block by itself. AI Studio can render the page again and drop the panel.
  function place() {
    const all = blocks();
    const first = all[0];
    if (!panel || !first) return;
    const isDialog = all.length > 1;
    if (panel.isConnected && (isDialog ? panel.nextElementSibling === first : panel.previousElementSibling === first)) return;
    if (isDialog) first.before(panel);
    else first.after(panel);
    Object.assign(panel.style, isDialog ? { position: "sticky", top: "8px", zIndex: "5" } : { position: "", top: "", zIndex: "" });
  }

  function clear() {
    panel?.remove();
    panel = null;
    current = { phase: "none" };
    void sound(true);
  }

  /**
   * @param {SpeechJob} job
   * @param {string} error
   */
  async function fail(job, error) {
    current = { phase: "ended", job };
    void sound(true);
    const heading = `Snowgate did not make ${nameOf(job.file)}`;
    show(heading, [error]);
    try {
      await ask({ type: "speech_fail", id: job.id, error });
    } catch (err) {
      // For example cancelled with Ctrl+C in the meantime, or Snowgate stopped.
      show(heading, [error, err instanceof Error ? err.message : String(err)]);
    }
  }

  /** @param {SpeechJob} job */
  const skip = (job) => button("Skip this clip", () => void fail(job, "The person skipped this clip in AI Studio."));

  /** @param {HTMLInputElement | HTMLTextAreaElement} field @param {string} value */
  function setValue(field, value) {
    field.value = value;
    field.dispatchEvent(new Event("input", { bubbles: true }));
  }

  // Until AI Studio has loaded its voices, the page shows placeholder voices,
  // Zephyr and Puck, and changes them later; a voice window opened before that
  // never reacts to a search. The speaker's card says "Select a voice" for that
  // time. With Run settings closed there is no card, so this waits a while.
  // (Read from the page on 2026-12-21.)
  const VOICES_UNKNOWN_MS = 15_000;
  function voicesLoaded() {
    const card = document.querySelector("ms-voice-settings");
    return card ? !/Select a voice/i.test(card.textContent ?? "") : performance.now() > VOICES_UNKNOWN_MS;
  }

  async function openPage() {
    await openFirstBlock();
    await waitFor(() => voicesLoaded() || null, "AI Studio did not load its voices.");
  }

  async function openFirstBlock() {
    if (blocks().length > 0) return;
    const card = await waitFor(() => [...document.querySelectorAll("ms-speech-zero-state mat-card")].find((c) => c.textContent?.includes("Create new dialog")), "AI Studio's speech page has no Create new dialog card.");
    /** @type {HTMLElement} */ (card).click();
    await waitFor(() => blocks().length > 0 || null, "AI Studio's speech page has no text field.");
  }

  async function addBlock() {
    const count = blocks().length;
    const add = await waitFor(() => [...document.querySelectorAll("ms-speech-prompt button")].find((b) => b.textContent?.trim().endsWith("Add speech block")), "AI Studio's speech page has no Add speech block button.");
    /** @type {HTMLElement} */ (add).click();
    await waitFor(() => blocks().length === count + 1 || null, "AI Studio did not add a speech block.");
  }

  /** @param {number} index */
  async function deleteBlock(index) {
    const count = blocks().length;
    const button = blocks()[index]?.querySelector('button[aria-label="Delete speech block"]');
    if (!button) throw new Error("AI Studio's speech block has no Delete button.");
    /** @type {HTMLElement} */ (button).click();
    await waitFor(() => blocks().length === count - 1 || null, "AI Studio did not delete a speech block.");
  }

  // AI Studio has no way to choose the speaker of a block: a new block gets the
  // other speaker than the block above it. For the same speaker again, add two
  // blocks and delete the first of them. (Read from the page on 2026-12-21.)
  /** @param {Array<1 | 2>} speakers one for each line */
  async function arrangeBlocks(speakers) {
    await openPage();
    while (blocks().length > 1) await deleteBlock(blocks().length - 1);
    if (speakerShown(blocks()[0]) !== speakers[0]) {
      await addBlock();
      await deleteBlock(0);
    }
    for (let i = 1; i < speakers.length; i++) {
      await addBlock();
      if (speakerShown(blocks()[i]) !== speakers[i]) {
        await addBlock();
        await deleteBlock(i);
      }
    }
    const shown = blocks().map(speakerShown);
    if (shown.join() !== speakers.join()) throw new Error("AI Studio did not arrange the speakers as asked. In AI Studio, click New chat, then ask for the clip again.");
  }

  /** @param {Element} card */
  const nameOfCard = (card) => card.getAttribute("data-voice-name") ?? "";

  /** @typedef {{ kind: "found", card: Element } | { kind: "missing" } | { kind: "silent" }} VoiceSearch */

  // The window keeps the last search, and the same word again changes nothing
  // unless the box was empty for a moment, so this clears it before typing.
  // missing: the list reacted, and the voice is not in it.
  // silent: the list did not react. A window that opened before the voices were
  // loaded shows them later, but never reacts to a search. (Seen on 2026-12-21.)
  /**
   * @param {HTMLInputElement} search
   * @param {() => Element[]} cards
   * @param {string} voice
   * @returns {Promise<VoiceSearch>}
   */
  async function findVoice(search, cards, voice) {
    const names = () => cards().map(nameOfCard).join();
    let missed = 0;
    for (let round = 0; round < 3; round++) {
      setValue(search, "");
      await wait(RETYPE_GAP_MS);
      const all = names();
      setValue(search, voice);
      for (let waited = 0; waited < 1000; waited += 100) {
        const card = cards().find((c) => nameOfCard(c).toLowerCase() === voice.toLowerCase());
        if (card) return { kind: "found", card };
        await wait(100);
      }
      if (all !== "" && names() !== all && ++missed === 2) return { kind: "missing" };
    }
    return { kind: "silent" };
  }

  // The chip of a block opens the voices for its speaker, in every block of that speaker.
  /** @param {number} index @param {string} voice */
  async function chooseVoice(index, voice) {
    const shown = () => voiceShown(blocks()[index]);
    if (shown().toLowerCase() === voice.toLowerCase()) return;
    // A silent window is closed and opened again: the new one reacts.
    for (const end = Date.now() + LOAD_MS; Date.now() < end; ) {
      const open = await waitFor(() => blocks()[index]?.querySelector(".voice-chip"), "AI Studio's speech block has no speaker button.");
      /** @type {HTMLElement} */ (open).click();
      const search = await waitFor(() => /** @type {HTMLInputElement | null} */ (document.querySelector(VOICE_SEARCH)), "AI Studio's voice list did not open.");
      const dialog = search.closest("mat-dialog-container");
      /** @type {VoiceSearch} */
      let result;
      try {
        result = await findVoice(search, () => [...(dialog?.querySelectorAll("[data-voice-name]") ?? [])], voice);
        if (result.kind === "found") {
          const name = nameOfCard(result.card);
          /** @type {HTMLElement | null} */ (result.card.querySelector("button.voice-card-content"))?.click();
          await waitFor(() => shown() === name || null, `AI Studio did not change the voice to ${name}.`);
        }
      } finally {
        /** @type {HTMLElement | null | undefined} */ (dialog?.querySelector('button[aria-label="Close panel"]'))?.click();
      }
      // A click on a speaker while the window still closes gets lost, and leaves every speaker button dead.
      await waitFor(() => (document.querySelector("mat-dialog-container, .cdk-overlay-backdrop") ? null : true), "AI Studio's voice list did not close.");
      await wait(CLOSED_MS);
      if (result.kind === "found") return;
      if (result.kind === "missing") throw new Error(`AI Studio has no voice named ${voice}.`);
    }
    throw new PageStuck("AI Studio's voice list did not answer.");
  }

  /** @param {number} index @param {string} style empty for none */
  async function setStyle(index, style) {
    const shown = () => styleShown(blocks()[index]);
    const want = style === "" ? NO_STYLE : style;
    if (shown() === want) return;
    const open = await waitFor(() => blocks()[index]?.querySelector(STYLE_CHIP), "AI Studio's speech page has no Style button.");
    /** @type {HTMLElement} */ (open).click();
    const field = await waitFor(() => /** @type {HTMLTextAreaElement | null} */ (document.querySelector(STYLE_FIELD)), "AI Studio's style box did not open.");
    field.focus();
    setValue(field, style);
    field.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", code: "Enter", keyCode: 13, bubbles: true, cancelable: true }));
    /** @type {HTMLElement | null} */ (document.querySelector(".cdk-overlay-backdrop"))?.click();
    await waitFor(() => (document.querySelector(STYLE_FIELD) ? null : true), "AI Studio's style box did not close.");
    await waitFor(() => shown() === want || null, "AI Studio did not take the style.");
  }

  const clickRun = () => /** @type {HTMLElement | null} */ (document.querySelector(RUN_BUTTON))?.click();

  // Allows exactly the clips that the button counted, not ones that came since.
  /** @param {SpeechJob} job */
  function runAll(job) {
    const ids = waiting;
    return button(`Run all ${ids.length} waiting clips`, () => {
      ask({ type: "speech_allow", ids }).then(
        () => {
          if (current.phase === "watching" && current.job.id === job.id && current.watch.phase === "ready") clickRun();
        },
        (err) => show("Snowgate did not run the clips", [err instanceof Error ? err.message : String(err)], [skip(job)]),
      );
    }, true);
  }

  /** @param {SpeechJob} job */
  async function fill(job) {
    current = { phase: "filling", job };
    try {
      const lines = SnowgateSpeech.linesOf(job);
      const speakers = SnowgateSpeech.speakersOf(lines);
      const heading = `Filling in ${nameOf(job.file)}`;
      await openPage();
      show(heading, []);
      await arrangeBlocks(speakers);
      for (const speaker of new Set(speakers)) {
        const index = speakers.indexOf(speaker);
        const voice = lines[index]?.voice;
        if (voice) await chooseVoice(index, voice);
      }
      for (const [i, line] of lines.entries()) {
        if (lines.length > 1) show(heading, [`Line ${i + 1} of ${lines.length}`]);
        await setStyle(i, line.style ?? "");
        const block = blocks()[i];
        const field = block && textField(block);
        if (!field) throw new Error("AI Studio's speech block has no text field.");
        setValue(field, line.text);
      }
      lastFilled = lines.map((l) => l.text).join("\n");
      if (pageText() !== lastFilled) throw new PageStuck("AI Studio did not keep every line.");
      // Never a clip in a wrong voice, which nobody might notice.
      const wrong = lines.findIndex((l, i) => l.voice && voiceShown(blocks()[i]).toLowerCase() !== l.voice.toLowerCase());
      if (wrong !== -1) throw new PageStuck(`AI Studio changed the voice ${lines[wrong]?.voice} to ${voiceShown(blocks()[wrong])}.`);
      await waitFor(() => document.querySelector(`${RUN_BUTTON}[aria-disabled="false"]`), "AI Studio did not take the text.");
      await sound(false);
      current = { phase: "watching", job, watch: SnowgateSpeech.startWatch(playerView()) };
      showWatch(job, current.watch);
      // A page that nobody clicked since it loaded may not play sound, and AI
      // Studio gives the clip only after playing it. So the first Run after a
      // load is the person's. When this click does nothing, the panel still asks for theirs.
      if (job.autoRun && navigator.userActivation.hasBeenActive) clickRun();
    } catch (err) {
      // What is left on the page is Snowgate's own, so the next clip may replace it.
      lastFilled = pageText();
      if (!(err instanceof PageStuck)) return fail(job, err instanceof Error ? err.message : String(err));
      current = { phase: "stuck", job };
      show("AI Studio's page did not finish loading", [err.message, `${nameOf(job.file)} still waits. Snowgate fills it in again after a reload.`], [reloadPage(job), skip(job)]);
      tellRefused(job, err.message);
    }
  }

  /** @param {SpeechJob} job */
  const reloadPage = (job) => button("Reload the page", () => void ask({ type: "hard_reload" }).catch((err) => show("The page did not reload", [String(err), "Reload it with Cmd+Shift+R or Ctrl+Shift+R."], [skip(job)])), true);

  // One line in Snowgate's terminal, because the person may not look at this page.
  /** @param {SpeechJob} job @param {string} why */
  function tellRefused(job, why) {
    const minutes = Math.round(performance.now() / 60_000);
    ask({ type: "speech_refused", id: job.id, reason: why, clips: madeOnThisPage, minutes }).catch((err) => console.warn("Snowgate was not told:", err));
  }

  /**
   * @param {SpeechJob} job
   * @param {import("./types").Watch} watch
   */
  function showWatch(job, watch) {
    const name = nameOf(job.file);
    if (watch.phase === "generating") show(`Making ${name}`, ["The tab is muted while AI Studio plays the clip. Snowgate then saves it. Keep this page open."], [skip(job)]);
    if (watch.phase !== "ready") return;
    if (!watch.stopped) return show(`Click Run to make ${name}`, [`Run is at the bottom right of this page. Snowgate then saves the clip as ${job.file}`], [...(waiting.length > 1 ? [runAll(job)] : []), skip(job)]);
    const said = reason ? [`AI Studio says: ${reason}`] : [];
    if (!STALE_PAGE.test(reason)) return show("AI Studio stopped without a clip", [...said, `Click Run to try ${name} again.`], [skip(job)]);
    show("AI Studio needs a reload", [...said, `Snowgate then fills in ${name} again, and you click Run.`], [reloadPage(job), skip(job)]);
  }

  /**
   * @param {SpeechJob} job
   * @param {string} src
   */
  async function send(job, src) {
    current = { phase: "sending", job };
    madeOnThisPage++;
    void sound(true);
    show(`Saving ${nameOf(job.file)}`, []);
    // A dialog names each voice and style one time.
    /** @param {(b: Element) => string} shown */
    const used = (shown) => [...new Set(blocks().map(shown).filter(Boolean))].join(", ");
    /** @type {import("./types").SpeechState} */
    const state = await ask({ type: "speech_audio", id: job.id, wav: src.slice(src.indexOf(",") + 1), voice: used(voiceShown), style: used((b) => (styleShown(b) === NO_STYLE ? "" : styleShown(b))) });
    current = { phase: "ended", job };
    if (state.kind === "done") show(`Saved ${nameOf(state.file)}`, [`${state.seconds.toFixed(1)} seconds, in ${state.file}`]);
    else if (state.kind === "failed") show(`Snowgate did not save ${nameOf(job.file)}`, [state.error]);
  }

  // Runs on every change of the page, because a timer in a hidden tab can miss the stub.
  function look() {
    if (current.phase !== "watching") return;
    const { job, watch } = current;
    if (watch.phase === "generating") reason = failureShown() || reason;
    const now = SnowgateSpeech.nextWatch(watch, playerView(), Date.now());
    if (now.phase === "finished") {
      // Reported to Snowgate too: a job left waiting would hold up speak and every later clip.
      send(job, now.src).catch((err) => fail(job, `${err instanceof Error ? err.message : String(err)} The clip is still in AI Studio, under Download.`));
      return;
    }
    if (watch.phase === "ready" && now.phase === "generating") reason = "";
    current = { phase: "watching", job, watch: now };
    if (now.phase === watch.phase) return;
    showWatch(job, now);
    if (now.phase === "ready" && now.stopped) tellRefused(job, reason || "no reason shown");
  }

  async function poll() {
    if (!onSpeechPage()) {
      if (current.phase !== "none") clear();
      return;
    }
    place();
    look();
    const busy = current.phase === "filling" || current.phase === "sending" || (current.phase === "watching" && current.watch.phase !== "ready");
    // A hidden tab renders nothing, so it cannot be filled in.
    if (busy || document.visibilityState !== "visible") return;
    /** @type {SpeechJob | null} */
    let job;
    /** @type {string[]} */
    let ids;
    try {
      ({ job, waiting: ids } = await ask({ type: "speech_next" }));
    } catch {
      return; // Snowgate is not running, which is normal here. The popup shows the connection.
    }
    if (current.phase === "watching" && current.watch.phase !== "ready") return; // Run was clicked during the request
    if (job === null) {
      if (current.phase === "asking" || current.phase === "stuck" || current.phase === "watching") clear(); // cancelled with Ctrl+C
      return;
    }
    const changed = ids.join() !== waiting.join();
    waiting = ids;
    if (current.phase !== "none" && current.job.id === job.id) {
      if (changed && current.phase === "watching") showWatch(job, current.watch);
      return;
    }
    const next = job;
    if (SnowgateSpeech.canFill(pageText(), lastFilled)) return void fill(next);
    current = { phase: "asking", job: next };
    show(`Snowgate has a clip to make: ${nameOf(next.file)}`, ["This page already has text of yours. Snowgate replaces it only when you say so."], [button("Replace my text", () => void fill(next), true), skip(next)]);
  }

  // A reload in the middle of a clip leaves the tab muted.
  if (onSpeechPage()) void sound(true);
  new MutationObserver(look).observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ["src", "aria-label"] });
  setInterval(() => void poll(), POLL_MS);
})();
