// @ts-check
// Runs in AI Studio. When Gemini calls a function, AI Studio shows a box with
// the name, the arguments, an "Enter a function response" field and Send.
// This script answers those boxes with Snowgate's tools, asks the person
// before a command that needs approval, and hides answered boxes.
//
// The hooks below were read from AI Studio's page on 2026-12-15: component
// names and ARIA labels, not generated class names. Each call is one chat
// turn, and its turn-<uuid> id lasts through Send and scrolling.
//
// A box runs by itself only after the person pressed Run in this tab, so a
// reloaded tab or an old prompt from History never runs a tool unasked: those
// boxes get a "Run … with Snowgate" button. Calls to functions that are not
// Snowgate's are left alone.

const { PANEL, SHORT_MS, ask, wait, waitFor, button, title, paragraph } = SnowgatePage;
const TURN = "ms-chat-turn";
const CALL_BOX = "ms-function-call-chunk";
const CALL_NAME = ".title-text";
const CALL_ARGS = "pre code";
const RESPONSE_FIELD = 'input[aria-label="Enter a function response"]';
const SEND = 'button[type="submit"]';
const PROMPT_FIELD = 'textarea[aria-label="Enter a prompt"]';
const RUN_BUTTON = "ms-run-button button";
const ON_CLASS = "snowgate-on";
const LOOP_MS = 700;
const SEND_WAIT_MS = 5000;

/** @typedef {import("./types").CallState} CallState */
/** @typedef {import("./types").Outcome} Outcome */
// waitsFor says why a waiting_click call waits: a box that was open before
// the person's Run, or a tool that changes things while "Ask before changes" is on.
/** @typedef {{ state: CallState, name: string, args: Record<string, unknown>, parseError?: string, waitsFor?: "click" | "change", command?: string, reason?: string, error?: string, response?: string }} Call */

/** @type {Map<string, Call>} */
const calls = new Map();
let answering = false;
// True after the person pressed Run in this prompt; see the header.
let armed = false;
let promptPath = location.pathname;
/** @type {Set<string> | null} Snowgate's function names; null until Snowgate answers */
let toolNames = null;
/** @type {Set<string>} Snowgate's tools that change the folder or run commands */
let changeNames = new Set();
// "Ask before changes" in the popup; on unless the person turned it off.
let askChanges = true;

// Answered boxes keep their filled field, which can hold thousands of
// characters; only the header with the function name stays visible, and the
// turn's edit and rerun strip goes too, so answered calls read as a short list.
// Only while answering is on, so with Snowgate stopped the page looks as AI Studio made it.
const ANSWERED_CALL = `html.${ON_CLASS} ${TURN}:has(${CALL_BOX}):not(:has(${CALL_BOX} ${SEND}))`;
const style = document.createElement("style");
style.textContent = `
${ANSWERED_CALL} ${CALL_BOX} .mat-expansion-panel-content-wrapper { display: none !important; }
${ANSWERED_CALL} .turn-action-strip { display: none !important; }
${ANSWERED_CALL} .chat-turn-container { padding-top: 0 !important; padding-bottom: 4px !important; }
`;
document.head.append(style);

// Chrome stops the extension's service worker when one request takes over
// 30 s, as a long command can, and the reply is lost. Asking again is safe:
// Snowgate keeps each turn's result and does not run the tool twice.
const WORKER_STOPPED = /message (port|channel) closed|did not answer/i;
const ASK_ATTEMPTS = 4;

/** @param {any} msg */
async function askAgainIfStopped(msg) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await ask(msg);
    } catch (err) {
      if (attempt >= ASK_ATTEMPTS || !(err instanceof Error) || !WORKER_STOPPED.test(err.message)) throw err;
    }
  }
}

/** @param {string} id */
function turnById(id) {
  return /** @type {HTMLElement | null} */ (document.getElementById(id));
}

/** @param {Element} turn */
function boxOf(turn) {
  const box = turn.querySelector(CALL_BOX);
  const field = /** @type {HTMLInputElement | null} */ (box?.querySelector(RESPONSE_FIELD) ?? null);
  const send = /** @type {HTMLButtonElement | null} */ (box?.querySelector(SEND) ?? null);
  return { box, field, send };
}

/** @returns {Array<{ id: string, name: string, argsText: string }>} */
function openCalls() {
  return [...document.querySelectorAll(TURN)].flatMap((turn) => {
    const { box, field, send } = boxOf(turn);
    if (!box || !field || !turn.id) return [];
    if (!SnowgateCalls.isOpen({ hasSend: send !== null, value: field.value })) return [];
    return [{ id: turn.id, name: box.querySelector(CALL_NAME)?.textContent?.trim() ?? "", argsText: box.querySelector(CALL_ARGS)?.textContent ?? "" }];
  });
}

/**
 * @param {string} id
 * @param {import("./types").CallEvent} event
 * @param {Partial<Call>} [changes]
 */
function move(id, event, changes = {}) {
  const call = calls.get(id);
  if (!call) return;
  calls.set(id, { ...call, ...changes, state: SnowgateCalls.next(call.state, event) });
  render(id);
}

// Pastes the answer and clicks Send. AI Studio's form reads the field's input
// event; Send enables a moment later for long answers. One delivery per box
// at a time: a second Send click on the same box stops the model's run.
/** @type {Set<string>} */
const delivering = new Set();
/** @type {Map<string, number>} */
const sentAt = new Map();
// A box shown empty again this long after its Send was re-rendered by AI
// Studio, not just slow to update, so the kept answer is pasted again.
const RESEND_AFTER_MS = 3000;

/** @returns {string} */
function runButtonText() {
  return document.querySelector(RUN_BUTTON)?.textContent?.replace(/\s+/g, " ").trim() ?? "";
}

// While Gemini's turn is still streaming, the Run button reads
// "progress_activity Stop" (an icon name, then Stop). Answers wait until it
// ends, so every call of that turn is on the page before any Send. No stall
// was traced to an early Send: the ones seen live were malformed calls.
const MODEL_BUSY = /\bStop\b/;
const SETTLE_MS = 500;
const BUSY_WAIT_MS = 120_000;

async function untilModelIdle() {
  for (let waited = 0; waited < BUSY_WAIT_MS && MODEL_BUSY.test(runButtonText()); waited += 200) await wait(200);
  await wait(SETTLE_MS);
}

/**
 * @param {string} id
 * @returns {Promise<void>}
 */
async function deliver(id) {
  const call = calls.get(id);
  const turn = turnById(id);
  if (!call?.response || !turn || delivering.has(id)) return;
  if (Date.now() - (sentAt.get(id) ?? 0) < RESEND_AFTER_MS) return;
  const { field, send } = boxOf(turn);
  if (!field || !send) return; // answered already
  delivering.add(id);
  try {
    await untilModelIdle();
    if (field.value !== call.response) {
      field.value = call.response;
      field.dispatchEvent(new Event("input", { bubbles: true }));
    }
    for (let waited = 0; waited < SEND_WAIT_MS; waited += 200) {
      await wait(200);
      if (send.getAttribute("aria-disabled") !== "true") {
        // The answer stays kept: if AI Studio shows this box empty again, it is pasted again.
        sentAt.set(id, Date.now());
        send.click();
        return;
      }
    }
  } finally {
    delivering.delete(id);
  }
}

/**
 * @param {string} id
 * @param {Outcome} outcome
 */
function settle(id, outcome) {
  if (outcome.kind === "needs_approval") {
    move(id, "got_approval", { command: outcome.command, reason: outcome.reason });
    return;
  }
  move(id, "got_answer", { response: JSON.stringify(outcome.response) });
  void deliver(id);
}

/** @param {string} id */
async function run(id) {
  const call = calls.get(id);
  if (!call) return;
  if (call.parseError) {
    settle(id, { kind: "answer", response: { error: call.parseError } });
    return;
  }
  try {
    settle(id, await askAgainIfStopped({ type: "call", turnId: id, name: call.name, args: call.args }));
  } catch (err) {
    move(id, "failed", { error: err instanceof Error ? err.message : String(err) });
  }
}

// The arguments of a call the person is asked about, shortened so a long
// file body does not fill the page.
const ARGS_SHOWN = 1200;
/** @param {Record<string, unknown>} args */
function argsBlock(args) {
  const code = document.createElement("code");
  const text = JSON.stringify(args, null, 2);
  code.textContent = text.length > ARGS_SHOWN ? `${text.slice(0, ARGS_SHOWN)}\n… (${text.length - ARGS_SHOWN} more characters)` : text;
  return code;
}

/** @param {string} id */
function render(id) {
  const call = calls.get(id);
  const turn = turnById(id);
  const box = turn?.querySelector(CALL_BOX);
  if (!call || !box) return;
  box.querySelector(`.${PANEL}`)?.remove();
  if (call.state !== "waiting_click" && call.state !== "waiting_approval") return;

  const panel = document.createElement("div");
  panel.className = PANEL;
  const actions = document.createElement("div");
  actions.className = "snowgate-actions";
  if (call.state === "waiting_click") {
    if (call.error) {
      panel.append(title("Snowgate could not run this call"), paragraph(call.error));
    } else if (call.waitsFor === "change") {
      panel.append(title(`Gemini wants to run ${call.name}`), argsBlock(call.args));
      const why = paragraph("This tool changes files or runs a command, and Ask before changes is on.");
      why.className = "snowgate-why";
      panel.append(why);
    } else {
      panel.append(title("Snowgate is waiting for you"), paragraph("This call was open before you clicked Run in this tab, so it runs only when you say so."));
    }
    actions.append(
      button(`Run ${call.name} with Snowgate`, () => {
        move(id, "click_run", { error: undefined });
        void run(id);
      }, true),
      button("Deny", () => {
        move(id, "deny", { response: JSON.stringify(SnowgateCalls.deniedCall(call.name)) });
        void deliver(id);
      }),
    );
    panel.append(actions);
  } else {
    const command = call.command ?? "";
    const code = document.createElement("code");
    code.textContent = command;
    const why = paragraph(`It needs your OK because it ${call.reason ?? "is not read-only"}.`);
    why.className = "snowgate-why";
    panel.append(title("Snowgate needs your OK to run this command"), code, why);
    actions.append(
      button("Allow", async () => {
        move(id, "allow");
        try {
          settle(id, await askAgainIfStopped({ type: "approve", turnId: id, command }));
        } catch (err) {
          move(id, "failed", { error: err instanceof Error ? err.message : String(err) });
        }
      }, true),
      button("Deny", () => {
        move(id, "deny", { response: JSON.stringify(SnowgateCalls.deniedResponse(command)) });
        void deliver(id);
      }),
    );
    panel.append(actions);
  }
  box.append(panel);
}

async function loop() {
  if (location.pathname !== promptPath) {
    // A new chat gets its own address after the first Run; any other change is another prompt.
    if (!promptPath.endsWith("/new_chat")) armed = false;
    promptPath = location.pathname;
  }
  for (const open of openCalls()) {
    const known = calls.get(open.id);
    if (known) {
      // AI Studio re-renders turns: paste the kept answer again, or put the panel back.
      if (known.response) await deliver(open.id);
      else if (known.state.startsWith("waiting") && !turnById(open.id)?.querySelector(`.${PANEL}`)) render(open.id);
      continue;
    }
    if (!answering) continue;
    if (toolNames && !toolNames.has(open.name)) continue;
    const parsed = SnowgateCalls.parseArgs(open.argsText);
    const call = { name: open.name, args: parsed.ok ? parsed.args : {}, ...(parsed.ok ? {} : { parseError: parsed.error }) };
    const asksFirst = askChanges && changeNames.has(open.name);
    if (armed && toolNames && !asksFirst) {
      calls.set(open.id, { ...call, state: SnowgateCalls.next(undefined, "seen_new") });
      void run(open.id);
    } else {
      calls.set(open.id, { ...call, waitsFor: armed && toolNames ? "change" : "click", state: SnowgateCalls.next(undefined, "seen_existing") });
      render(open.id);
    }
  }
}

// Only the person's own Run arms this tab: a trusted click on Run, or
// Cmd+Enter or Ctrl+Enter in the prompt field. Rerun on an old turn does not.
document.addEventListener("click", (e) => {
  if (e.isTrusted && e.target instanceof Element && e.target.closest(RUN_BUTTON)) armed = true;
}, true);
document.addEventListener("keydown", (e) => {
  if (e.isTrusted && e.key === "Enter" && (e.metaKey || e.ctrlKey) && e.target instanceof Element && e.target.matches(PROMPT_FIELD)) armed = true;
}, true);

async function refreshToolNames() {
  try {
    const { declarations, changes } = await ask({ type: "declarations" });
    toolNames = new Set(declarations.map((/** @type {{ name: string }} */ d) => d.name));
    changeNames = new Set(changes);
  } catch {
    // Snowgate is not running yet: boxes wait for a click, which shows why.
    toolNames = null;
  }
}

const SWITCH = (/** @type {string} */ label) => `button[role="switch"][aria-label="${label}"]`;

// Prepares the open prompt as a person would in the Run settings panel:
// Function calling on, with Snowgate's declarations, and Snowgate's rules as
// System instructions, because AI Studio has no channel for an MCP server's
// instructions. AI Studio refuses Function calling while Grounding with Google
// Search is on (checked live on 2026-12-15), so that is turned off first.
/** @returns {Promise<{ tools: number, turnedOff: string[] }>} */
async function loadTools() {
  const { declarations, changes, instructions } = await ask({ type: "setup" });
  await waitFor(() => document.querySelector(RUN_BUTTON), "AI Studio's prompt did not load. Try again when the page is ready.");
  toolNames = new Set(declarations.map((/** @type {{ name: string }} */ d) => d.name));
  changeNames = new Set(changes);
  /** @type {string[]} */
  const turnedOff = [];
  if (document.querySelector(SWITCH("Grounding with Google Search"))?.getAttribute("aria-checked") === "true") {
    await setSwitch("Grounding with Google Search", false);
    turnedOff.push("Grounding with Google Search");
  }
  await setSwitch("Function calling", true);
  await fillDeclarations(JSON.stringify(declarations, null, 2));
  await fillSystemInstructions(instructions);
  return { tools: declarations.length, turnedOff };
}

// Clicks a Run settings switch and waits until AI Studio shows the new state;
// a click right after another switch changed is sometimes ignored.
/**
 * @param {string} label
 * @param {boolean} on
 */
async function setSwitch(label, on) {
  const want = String(on);
  for (let attempt = 1; attempt <= 3; attempt++) {
    const toggle = await waitFor(() => /** @type {HTMLElement | null} */ (document.querySelector(SWITCH(label))), "Open the Run settings panel in AI Studio, then try again.", SHORT_MS);
    if (toggle.getAttribute("aria-checked") === want) return;
    await wait(300);
    toggle.click();
    for (let waited = 0; waited < 1500; waited += 100) {
      if (document.querySelector(SWITCH(label))?.getAttribute("aria-checked") === want) return;
      await wait(100);
    }
  }
  throw new Error(`AI Studio did not turn ${on ? "on" : "off"} ${label}. Change it in Run settings, then try again.`);
}

/** @param {string} text */
async function fillDeclarations(text) {
  const edit = await waitFor(() => document.querySelector('button[aria-label="Edit function declarations"]:not([aria-disabled="true"])'), "AI Studio has no Edit button for function declarations here.");
  /** @type {HTMLElement} */ (edit).click();
  const dialog = await waitFor(() => document.querySelector("mat-dialog-container"), "The function declarations window did not open.");
  [...dialog.querySelectorAll("button")].find((b) => b.textContent?.trim().endsWith("Code Editor"))?.click();
  // The editor is in the page but has no size until the Code Editor tab shows it.
  const editor = await waitFor(() => {
    const area = dialog.querySelector("textarea");
    return area && area.getBoundingClientRect().height > 0 ? area : null;
  }, "The function declarations window has no code editor.");
  editor.value = text;
  editor.dispatchEvent(new Event("input", { bubbles: true }));
  const save = await waitFor(() => [...dialog.querySelectorAll("button")].find((b) => b.textContent?.trim() === "Save"), "The function declarations window has no Save button.");
  if (editor.value !== text) throw new Error("AI Studio did not take the tools. Try again.");
  save.click();
  await waitFor(() => (document.contains(dialog) ? null : true), "AI Studio did not save the tools.");
}

// The System instructions window saves as it changes, and closes with its own button.
/** @param {string} text */
async function fillSystemInstructions(text) {
  const open = await waitFor(() => document.querySelector('button[aria-label="System instructions"]'), "AI Studio has no System instructions here.");
  /** @type {HTMLElement} */ (open).click();
  const dialog = await waitFor(() => document.querySelector("mat-dialog-container"), "The System instructions window did not open.");
  const area = await waitFor(() => /** @type {HTMLTextAreaElement | null} */ (dialog.querySelector('textarea[aria-label="System instructions"]')), "The System instructions window has no text field.");
  area.value = text;
  area.dispatchEvent(new Event("input", { bubbles: true }));
  await wait(500);
  /** @type {HTMLElement | null} */ (dialog.querySelector('button[aria-label="Close panel"]'))?.click();
  await waitFor(() => (document.contains(dialog) ? null : true), "The System instructions window did not close.");
  const firstLine = text.split("\n")[0] ?? "";
  const shown = document.querySelector('button[aria-label="System instructions"]')?.textContent ?? "";
  if (!shown.includes(firstLine)) throw new Error("AI Studio did not keep the System instructions. Try again.");
}

chrome.runtime.onMessage.addListener((msg, _sender, reply) => {
  // The popup asks whether the active tab is AI Studio with this script in it.
  if (msg?.type === "ping") {
    reply({ ok: true });
    return false;
  }
  if (msg?.type !== "load_tools") return false;
  loadTools().then(
    (result) => reply({ ok: true, value: result }),
    (err) => reply({ ok: false, error: err instanceof Error ? err.message : String(err) }),
  );
  return true;
});

/** @param {boolean} on */
function setAnswering(on) {
  answering = on;
  document.documentElement.classList.toggle(ON_CLASS, on);
  if (on) void refreshToolNames();
}

chrome.storage.local.get("snowgateOn").then(({ snowgateOn }) => setAnswering(snowgateOn === true));
chrome.storage.local.get("snowgateAskChanges").then(({ snowgateAskChanges }) => (askChanges = snowgateAskChanges !== false));
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && "snowgateOn" in changes) setAnswering(changes.snowgateOn.newValue === true);
  if (area === "local" && "snowgateAskChanges" in changes) askChanges = changes.snowgateAskChanges.newValue !== false;
});

setInterval(() => void loop(), LOOP_MS);
