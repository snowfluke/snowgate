// @ts-check
// The toolbar popup. One render decides everything it shows from three facts:
// the saved key, what Snowgate answers, and whether the active tab is AI Studio.

const $ = (/** @type {string} */ id) => /** @type {HTMLElement} */ (document.getElementById(id));
const state = $("state");
const folder = $("folder");
const folderName = $("folderName");
const folderPath = $("folderPath");
const setup = $("setup");
const setupText = $("setupText");
const setupCommand = $("setupCommand");
const controls = $("controls");
const answer = $("answer");
const askSwitch = $("ask");
const load = /** @type {HTMLButtonElement} */ ($("load"));
const message = $("message");
const keyBox = /** @type {HTMLDetailsElement} */ ($("keyBox"));
const keyForm = /** @type {HTMLFormElement} */ ($("keyForm"));
const keyField = /** @type {HTMLInputElement} */ ($("key"));

const LOAD_LABEL = "Load tools into this prompt";

/** @typedef {{ kind: "no_key" } | { kind: "not_running" } | { kind: "wrong_key" } | { kind: "error", text: string } | { kind: "connected", folder: string, tools: number }} Connection */

/** @param {any} msg */
async function ask(msg) {
  const reply = await chrome.runtime.sendMessage(msg);
  if (!reply?.ok) throw new Error(reply?.error ?? "The extension did not answer.");
  return reply.value;
}

/** @returns {Promise<Connection>} */
async function connection() {
  const { snowgateKey } = await chrome.storage.local.get("snowgateKey");
  if (typeof snowgateKey !== "string" || snowgateKey === "") return { kind: "no_key" };
  try {
    const { folder, tools } = await ask({ type: "status" });
    return { kind: "connected", folder, tools };
  } catch (err) {
    const text = err instanceof Error ? err.message : String(err);
    if (/not running/i.test(text)) return { kind: "not_running" };
    if (/key is wrong/i.test(text)) return { kind: "wrong_key" };
    return { kind: "error", text };
  }
}

/** @returns {Promise<number | undefined>} the active tab, when it shows AI Studio */
async function aiStudioTab() {
  const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
  if (tab?.id === undefined) return undefined;
  try {
    const reply = await chrome.tabs.sendMessage(tab.id, { type: "ping" });
    return reply?.ok ? tab.id : undefined;
  } catch {
    return undefined; // no Snowgate content script: not AI Studio, or a tab opened before the extension
  }
}

/**
 * @param {string} text
 * @param {"idle" | "ok" | "warn" | "bad"} tone
 */
function showState(text, tone) {
  state.textContent = text;
  state.dataset.tone = tone;
}

/**
 * @param {string} text
 * @param {"plain" | "ok" | "bad"} [tone]
 */
function say(text, tone = "plain") {
  message.textContent = text;
  message.dataset.tone = tone;
}

/** @param {boolean} on */
function showAnswering(on) {
  answer.setAttribute("aria-checked", String(on));
}

async function render() {
  const [conn, tabId] = await Promise.all([connection(), aiStudioTab()]);
  const connected = conn.kind === "connected";
  folder.hidden = !connected;
  setup.hidden = connected;
  setupCommand.hidden = conn.kind !== "not_running" && conn.kind !== "no_key";
  controls.setAttribute("aria-disabled", String(!connected));
  answer.toggleAttribute("disabled", !connected);
  askSwitch.toggleAttribute("disabled", !connected);
  // snowgate speak alone serves speech clips and no tools.
  const speechOnly = conn.kind === "connected" && conn.tools === 0;
  load.disabled = !connected || speechOnly || tabId === undefined;
  if (conn.kind !== "connected" && conn.kind !== "not_running") keyBox.open = true;

  switch (conn.kind) {
    case "connected": {
      showState("Connected", "ok");
      const parts = conn.folder.split(/[\\/]/).filter(Boolean);
      folderName.textContent = parts[parts.length - 1] ?? conn.folder;
      folderPath.textContent = conn.folder;
      folderPath.title = `${conn.folder} · ${conn.tools} tools`;
      if (speechOnly) say("Speech clips only. Open aistudio.google.com/generate-speech.");
      else if (tabId === undefined) say("Open a prompt in aistudio.google.com to load the tools.");
      break;
    }
    case "no_key":
      showState("No key", "warn");
      setupText.textContent = "Start Snowgate in a terminal, then paste the key that it prints below.";
      break;
    case "not_running":
      showState("Not running", "warn");
      setupText.textContent = "Start Snowgate in a terminal for the folder that Gemini can use:";
      break;
    case "wrong_key":
      showState("Wrong key", "bad");
      setupText.textContent = "Snowgate refused this key. Paste the key that Snowgate printed when it started.";
      break;
    case "error":
      showState("Error", "bad");
      setupText.textContent = conn.text;
      break;
  }
}

answer.addEventListener("click", async () => {
  const on = answer.getAttribute("aria-checked") !== "true";
  await chrome.storage.local.set({ snowgateOn: on });
  showAnswering(on);
});

askSwitch.addEventListener("click", async () => {
  const on = askSwitch.getAttribute("aria-checked") !== "true";
  await chrome.storage.local.set({ snowgateAskChanges: on });
  askSwitch.setAttribute("aria-checked", String(on));
});

load.addEventListener("click", async () => {
  const tabId = await aiStudioTab();
  if (tabId === undefined) return say("Open a prompt in aistudio.google.com, or reload its tab, then try again.", "bad");
  load.disabled = true;
  load.textContent = "Loading tools…";
  say("");
  try {
    const reply = await chrome.tabs.sendMessage(tabId, { type: "load_tools" });
    if (!reply?.ok) throw new Error(reply?.error ?? "AI Studio did not answer.");
    const { tools, turnedOff } = reply.value;
    const off = turnedOff.length > 0 ? ` It turned off ${turnedOff.join(" and ")}, because AI Studio does not allow it with function calls.` : "";
    say(`Loaded ${tools} tools and Snowgate's instructions into this prompt.${off}`, "ok");
  } catch (err) {
    say(err instanceof Error ? err.message : String(err), "bad");
  } finally {
    load.textContent = LOAD_LABEL;
    load.disabled = false;
  }
});

keyForm.addEventListener("submit", async (e) => {
  e.preventDefault();
  const key = keyField.value.trim();
  if (key === "") return;
  await chrome.storage.local.set({ snowgateKey: key });
  keyField.value = "";
  keyBox.open = false;
  say("");
  await render();
});

chrome.storage.local.get("snowgateOn").then(({ snowgateOn }) => showAnswering(snowgateOn === true));
// On unless the person turned it off, as in the content script.
chrome.storage.local.get("snowgateAskChanges").then(({ snowgateAskChanges }) => askSwitch.setAttribute("aria-checked", String(snowgateAskChanges !== false)));
void render();
