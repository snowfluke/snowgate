// @ts-check
// The only part of the extension that talks to Snowgate. A page cannot reach
// 127.0.0.1 (CORS and local-network rules); this service worker can, through
// the manifest's host permission. Snowgate keeps each turn's result, so a
// request sent again after Chrome stopped this worker does not run a tool twice.

const SNOWGATE = "http://127.0.0.1:8001";

async function key() {
  const { snowgateKey } = await chrome.storage.local.get("snowgateKey");
  return typeof snowgateKey === "string" ? snowgateKey : "";
}

/**
 * @param {string} path
 * @param {unknown} [body]
 */
async function snowgate(path, body) {
  let res;
  try {
    res = await fetch(`${SNOWGATE}${path}`, {
      method: body === undefined ? "GET" : "POST",
      headers: { authorization: `Bearer ${await key()}`, ...(body === undefined ? {} : { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new Error("Snowgate is not running. Start it with: snowgate <folder> --aistudio");
  }
  if (res.status === 401) throw new Error("The key is wrong. Paste the key that Snowgate printed when it started.");
  if (path.startsWith("/aistudio/speech/") && (res.status === 400 || res.status === 409)) {
    // Written for the person: why this clip cannot be saved.
    throw new Error((await res.json()).error);
  }
  if (!res.ok) throw new Error(`Snowgate answered ${res.status}. Its terminal shows why.`);
  return res.json();
}

/**
 * @param {any} msg
 * @param {number | undefined} tabId the tab that asks
 * @returns {Promise<unknown>}
 */
async function handle(msg, tabId) {
  switch (msg?.type) {
    case "status": {
      const r = await snowgate("/aistudio/declarations");
      return { folder: r.folder, tools: r.declarations.length };
    }
    case "declarations": {
      const r = await snowgate("/aistudio/declarations");
      return { declarations: r.declarations, changes: r.changes };
    }
    case "setup": {
      const r = await snowgate("/aistudio/declarations");
      return { declarations: r.declarations, changes: r.changes, instructions: r.instructions };
    }
    case "call":
      return snowgate("/aistudio/call", { turnId: msg.turnId, name: msg.name, args: msg.args });
    case "approve":
      return snowgate("/aistudio/approve", { turnId: msg.turnId, command: msg.command });
    case "speech_next": {
      const { job, waiting } = await snowgate("/aistudio/speech/next?dialogs=1");
      // Snowgate 0.7.0 sends no list; the page then has no Run all button.
      return { job, waiting: waiting ?? [] };
    }
    case "speech_allow":
      return snowgate("/aistudio/speech/allow", { ids: msg.ids });
    case "speech_audio":
      return snowgate(`/aistudio/speech/${msg.id}/audio`, { wav: msg.wav, voice: msg.voice, style: msg.style });
    case "speech_fail":
      return snowgate(`/aistudio/speech/${msg.id}/fail`, { error: msg.error });
    case "speech_refused":
      return snowgate(`/aistudio/speech/${msg.id}/refused`, { reason: msg.reason, clips: msg.clips, minutes: msg.minutes });
    case "sound": {
      if (tabId === undefined) throw new Error("Only a page can change its sound.");
      const { mutedInfo } = await chrome.tabs.get(tabId);
      // The person's own mute stays: only a mute by this extension is taken back.
      if (msg.on ? mutedInfo?.muted && mutedInfo.extensionId === chrome.runtime.id : !mutedInfo?.muted) await chrome.tabs.update(tabId, { muted: !msg.on });
      return null;
    }
    case "hard_reload":
      if (tabId === undefined) throw new Error("Only a page can ask to be reloaded.");
      return chrome.tabs.reload(tabId, { bypassCache: true });
    default:
      throw new Error(`Unknown message ${String(msg?.type)}`);
  }
}

// The toolbar icon shows ON while answering is on, so the state is visible
// without opening the popup.
/** @param {unknown} on */
function showBadge(on) {
  void chrome.action.setBadgeText({ text: on === true ? "ON" : "" });
}
void chrome.action.setBadgeBackgroundColor({ color: "#8fd3ff" });
void chrome.action.setBadgeTextColor({ color: "#0a0f17" });
chrome.storage.local.get("snowgateOn").then(({ snowgateOn }) => showBadge(snowgateOn));
chrome.storage.onChanged.addListener((changes, area) => {
  if (area === "local" && "snowgateOn" in changes) showBadge(changes.snowgateOn.newValue);
});

chrome.runtime.onMessage.addListener((msg, sender, reply) => {
  handle(msg, sender.tab?.id).then(
    (value) => reply({ ok: true, value }),
    (err) => reply({ ok: false, error: err instanceof Error ? err.message : String(err) }),
  );
  return true; // answers asynchronously
});
