// Types for the extension's JavaScript, checked by `npm run check`
// (extension/tsconfig.json). Chrome's API is declared only as far as the
// extension uses it, so the project needs no @types/chrome.

export type CallState = "waiting_click" | "running" | "waiting_approval" | "answered";
export type CallEvent = "seen_new" | "seen_existing" | "click_run" | "got_answer" | "got_approval" | "failed" | "allow" | "deny";
export type FunctionResponse = { output: string } | { error: string };
export type Outcome = { kind: "answer"; response: FunctionResponse } | { kind: "needs_approval"; command: string; reason: string };

export type SpeechLine = { text: string; voice?: string; style?: string };
// One text, or the lines of a dialog.
export type SpeechJob = { id: string; file: string; autoRun: boolean } & (SpeechLine | { lines: SpeechLine[] });
export type SpeechState =
  | { kind: "waiting" | "saving" | "cancelled" }
  | { kind: "done"; file: string; seconds: number; voice: string; style: string }
  | { kind: "failed"; error: string };
// AI Studio's player and Run button at one moment.
export type PlayerView = { busy: boolean; src: string | null; button: string | null };
// ignore holds the audio that is not this clip: the one from before Run, and the pieces shown while AI Studio streams.
export type Watch =
  | { phase: "ready"; ignore: string[]; stopped: boolean }
  | { phase: "generating"; ignore: string[]; idleSince: number | null }
  | { phase: "finished"; src: string };

type Reply = (value: unknown) => void;
type StorageArea = {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
};

declare global {
  var SnowgateCalls: {
    next(state: CallState | undefined, event: CallEvent): CallState;
    parseArgs(text: string): { ok: true; args: Record<string, unknown> } | { ok: false; error: string };
    isOpen(box: { hasSend: boolean; value: string }): boolean;
    deniedResponse(command: string): { error: string };
    deniedCall(name: string): { error: string };
  };
  var SnowgateSpeech: {
    isSpeechPage(path: string): boolean;
    startWatch(view: PlayerView): Watch;
    nextWatch(watch: Watch, view: PlayerView, now: number): Watch;
    canFill(field: string, lastFilled: string | null): boolean;
    linesOf(job: SpeechJob): SpeechLine[];
    speakersOf(lines: SpeechLine[]): Array<1 | 2>;
  };
  var SnowgatePage: {
    PANEL: string;
    PageStuck: new (message: string) => Error;
    LOAD_MS: number;
    SHORT_MS: number;
    ask(msg: unknown): Promise<any>;
    wait(ms: number): Promise<unknown>;
    waitFor<T>(find: () => T | null | undefined, missing: string, ms?: number): Promise<T>;
    button(label: string, onClick: () => void, primary?: boolean): HTMLButtonElement;
    title(text: string): HTMLElement;
    paragraph(text: string): HTMLElement;
  };
  function importScripts(...urls: string[]): void;
  const chrome: {
    runtime: {
      sendMessage(msg: unknown): Promise<any>;
      id: string;
      getURL(path: string): string;
      onMessage: { addListener(fn: (msg: any, sender: { tab?: { id?: number } }, reply: Reply) => boolean | void): void };
    };
    storage: {
      local: StorageArea;
      session: StorageArea;
      onChanged: { addListener(fn: (changes: Record<string, { newValue?: unknown }>, area: string) => void): void };
    };
    action: {
      setBadgeText(details: { text: string }): Promise<void>;
      setBadgeBackgroundColor(details: { color: string }): Promise<void>;
      setBadgeTextColor(details: { color: string }): Promise<void>;
    };
    tabs: {
      query(q: { active: boolean; currentWindow: boolean }): Promise<Array<{ id?: number; url?: string }>>;
      sendMessage(tabId: number, msg: unknown): Promise<any>;
      reload(tabId: number, options: { bypassCache: boolean }): Promise<void>;
      get(tabId: number): Promise<{ mutedInfo?: { muted: boolean; extensionId?: string } }>;
      update(tabId: number, changes: { muted: boolean }): Promise<unknown>;
    };
  };
}
