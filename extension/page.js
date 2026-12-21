// @ts-check
// What every Snowgate script in AI Studio's page needs: messages to the
// service worker, waiting for the page, and Snowgate's panel. Loaded first, as
// a plain script, so it puts its functions on globalThis.
(() => {
  const PANEL = "snowgate-panel";
  const style = document.createElement("style");
  style.textContent = `
.${PANEL} { margin: 8px 0 4px; padding: 12px; border: 1px solid #1f2a3a; border-radius: 10px; background: #111926; color: #e8eef5; font: 13px/1.5 system-ui, sans-serif; overflow-wrap: anywhere; }
.${PANEL} p { margin: 0 0 8px; }
.${PANEL} .snowgate-title { display: flex; align-items: center; gap: 6px; margin: 0 0 8px; font-weight: 600; }
.${PANEL} .snowgate-title img { width: 16px; height: 16px; flex: none; }
.${PANEL} code { display: block; margin: 0 0 8px; padding: 8px; border-radius: 6px; background: #0a0f17; color: #e8eef5; font: 12px/1.45 ui-monospace, Menlo, monospace; white-space: pre-wrap; }
.${PANEL} .snowgate-why { color: #9fb0c3; }
.${PANEL} .snowgate-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.${PANEL} button { min-width: 88px; min-height: 32px; padding: 6px 12px; border-radius: 8px; border: 1px solid #1f2a3a; background: #0a0f17; color: #e8eef5; font: 600 13px/1 system-ui, sans-serif; cursor: pointer; }
.${PANEL} button.primary { background: #8fd3ff; border-color: #8fd3ff; color: #0a0f17; }
.${PANEL} button:focus-visible { outline: 2px solid #8fd3ff; outline-offset: 2px; }
@media (hover: hover) { .${PANEL} button:hover { border-color: #9fb0c3; } .${PANEL} button.primary:hover { background: #b3e2ff; border-color: #b3e2ff; } }
`;
  document.head.append(style);

  /**
   * @param {any} msg
   * @returns {Promise<any>}
   */
  async function ask(msg) {
    const reply = await chrome.runtime.sendMessage(msg);
    if (!reply?.ok) throw new Error(reply?.error ?? "The Snowgate extension did not answer.");
    return reply.value;
  }

  const wait = (/** @type {number} */ ms) => new Promise((r) => setTimeout(r, ms));

  // AI Studio loads its windows and lists when they are first used, which takes
  // long on a slow network.
  const LOAD_MS = 30_000;
  // For something that a loaded page shows at once, so that missing is an answer.
  const SHORT_MS = 5000;

  // The page did not show something it normally has: it still loads, a request of
  // it got lost, or Google changed it. A reload can help, unlike with a wrong voice name.
  class PageStuck extends Error {}

  /**
   * Waits for the page to show something, because AI Studio renders after
   * animations, and not at all while its tab is hidden.
   * @template T
   * @param {() => T | null | undefined} find
   * @param {string} missing what to tell the person when it never appears
   * @param {number} [ms]
   * @returns {Promise<T>}
   */
  async function waitFor(find, missing, ms = LOAD_MS) {
    for (let waited = 0; waited < ms; waited += 100) {
      const found = find();
      if (found) return found;
      await wait(100);
    }
    throw new PageStuck(missing);
  }

  /**
   * Only a person's click counts: AI Studio's own scripts, or text the model
   * wrote, cannot make a trusted click.
   * @param {string} label
   * @param {() => void} onClick
   * @param {boolean} [primary]
   */
  function button(label, onClick, primary = false) {
    const b = document.createElement("button");
    b.type = "button";
    b.textContent = label;
    if (primary) b.className = "primary";
    b.addEventListener("click", (e) => {
      if (!e.isTrusted) return;
      onClick();
    });
    return b;
  }

  // The panel's heading, with Snowgate's icon so the person knows who asks.
  /** @param {string} text */
  function title(text) {
    const p = document.createElement("p");
    p.className = "snowgate-title";
    const icon = document.createElement("img");
    icon.src = chrome.runtime.getURL("icons/icon-32.png");
    icon.alt = "";
    p.append(icon, text);
    return p;
  }

  /** @param {string} text */
  function paragraph(text) {
    const p = document.createElement("p");
    p.textContent = text;
    return p;
  }

  globalThis.SnowgatePage = { PANEL, PageStuck, LOAD_MS, SHORT_MS, ask, wait, waitFor, button, title, paragraph };
})();
