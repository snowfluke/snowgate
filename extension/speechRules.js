// @ts-check
// When a clip on AI Studio's speech page is finished, without the page or
// Chrome, so tests can load this file too.
//
// Read live on 2026-12-21, in clips of 1 to 57 seconds: after Run the button
// says Stop and the player gets a stub, a valid WAV of under 0.1 s, while the
// sound streams. Run comes back before the full clip does: the player keeps
// the stub, with a Pause button, until the live playback ends (16 s later in
// one clip). Then it gets the full WAV and a Play button. So "Run is back" is
// not the end, and neither is "the audio stopped changing".
//
//   ready      → generating  Run says Stop: the person clicked Run
//   generating → finished    Run is back, the button says Play, and the audio is new
//   generating → ready       Run is back and the player is gone: AI Studio stopped without a clip
(() => {
  // AI Studio takes the player away for a moment when it changes it.
  const GONE_MS = 3000;

  /** @param {string[]} list @param {string | null} src */
  const withSrc = (list, src) => (src === null || list.includes(src) ? list : [...list, src]);

  /**
   * @param {import("./types").PlayerView} view
   * @returns {import("./types").Watch}
   */
  function startWatch(view) {
    return { phase: "ready", ignore: withSrc([], view.src), stopped: false };
  }

  /**
   * @param {import("./types").Watch} watch
   * @param {import("./types").PlayerView} view
   * @param {number} now
   * @returns {import("./types").Watch}
   */
  function nextWatch(watch, view, now) {
    if (watch.phase === "finished") return watch;
    const ignore = withSrc(watch.ignore, view.src);
    if (view.busy) return { phase: "generating", ignore, idleSince: null };
    if (watch.phase === "ready") return { ...watch, ignore };
    if (view.src?.startsWith("data:audio/") && view.button === "Play" && !watch.ignore.includes(view.src)) return { phase: "finished", src: view.src };
    const idleSince = watch.idleSince ?? now;
    if (view.src === null && now - idleSince >= GONE_MS) return { phase: "ready", ignore: watch.ignore, stopped: true };
    return { ...watch, idleSince };
  }

  /**
   * The person's own text is never replaced without a click.
   * @param {string} field the text on the page
   * @param {string | null} lastFilled the text this script filled in last
   */
  function canFill(field, lastFilled) {
    return field.trim() === "" || field === lastFilled;
  }

  globalThis.SnowgateSpeech = { startWatch, nextWatch, canFill };
})();
