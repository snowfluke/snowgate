import { test } from "node:test";
import assert from "node:assert/strict";
import type { PlayerView, SpeechJob, SpeechLine, Watch } from "../../extension/types.d.ts";

type SpeechApi = {
  linesOf(job: SpeechJob): SpeechLine[];
  speakersOf(lines: SpeechLine[]): number[];
  isSpeechPage(path: string): boolean;
  startWatch(view: PlayerView): Watch;
  nextWatch(watch: Watch, view: PlayerView, now: number): Watch;
  canFill(field: string, lastFilled: string | null): boolean;
};
await import(new URL("../../extension/speechRules.js", import.meta.url).href);
const { linesOf, speakersOf, isSpeechPage, startWatch, nextWatch, canFill } = (globalThis as unknown as { SnowgateSpeech: SpeechApi }).SnowgateSpeech;

// Real clips are long; stubs are short.
const OLD = `data:audio/wav;base64,OLD${"A".repeat(20_000)}`;
const STUB = "data:audio/wav;base64,STUB";
const FULL = `data:audio/wav;base64,FULL${"A".repeat(20_000)}`;
const NONE = "https://aistudio.google.com/null";
const see = (busy: boolean, src: string | null, button: string | null): PlayerView => ({ busy, src, button });

function play(views: Array<[number, PlayerView]>, from: Watch): Watch {
  return views.reduce((w, [at, v]) => nextWatch(w, v, at), from);
}

// The steps and times are the ones read from AI Studio for a 20-second clip.
const STREAMED: Array<[number, PlayerView]> = [
  [5620, see(true, NONE, "Pause")],
  [6608, see(true, STUB, "Pause")],
  [10785, see(false, STUB, "Pause")],
  [26900, see(false, STUB, "Pause")],
];

test("the speech page is known with and without the Google account's number in its address (issue #28)", () => {
  for (const path of ["/generate-speech", "/u/0/generate-speech", "/u/1/generate-speech", "/u/12/generate-speech/"]) assert.equal(isSpeechPage(path), true, path);
  for (const path of ["/", "/prompts/new_chat", "/u/1/prompts/new_chat", "/u/generate-speech", "/u/x/generate-speech", "/generate-speech-old", "/apps/generate-speech"]) assert.equal(isSpeechPage(path), false, path);
});

test("the stub is never taken for the clip, however long it stays after Run is back", () => {
  const waiting = play(STREAMED, startWatch(see(false, OLD, "Play")));
  assert.equal(waiting.phase, "generating");
  assert.deepEqual(nextWatch(waiting, see(false, FULL, "Play"), 26918), { phase: "finished", src: FULL });
});

test("a pause during live playback does not make the stub the clip", () => {
  const paused = nextWatch(play(STREAMED, startWatch(see(false, null, null))), see(false, STUB, "Play"), 27000);
  assert.equal(paused.phase, "generating");
});

test("a stub that comes only after Run is back is not the clip, also when the person pauses", () => {
  const late = play([[1, see(true, NONE, "Pause")], [2, see(false, NONE, "Pause")], [3, see(false, STUB, "Pause")], [4, see(false, STUB, "Play")]], startWatch(see(false, null, null)));
  assert.equal(late.phase, "generating");
  // Seen for the first time already paused: only its size tells.
  const paused = play([[1, see(true, NONE, "Pause")], [2, see(false, STUB, "Play")]], startWatch(see(false, null, null)));
  assert.equal(paused.phase, "generating");
  // A longer piece that played before is not the clip either.
  const piece = `${STUB}${"B".repeat(20_000)}`;
  const longer = play([[1, see(true, NONE, "Pause")], [2, see(false, piece, "Pause")], [3, see(false, piece, "Play")]], startWatch(see(false, null, null)));
  assert.equal(longer.phase, "generating");
  assert.equal(nextWatch(longer, see(false, FULL, "Play"), 5).phase, "finished");
});

test("the clip from before Run is never taken for the new one", () => {
  const ready = startWatch(see(false, OLD, "Play"));
  assert.equal(nextWatch(ready, see(false, OLD, "Play"), 1).phase, "ready");
  const cancelled = play([[1, see(true, NONE, "Pause")], [2, see(false, OLD, "Play")]], ready);
  assert.equal(cancelled.phase, "generating");
});

test("when AI Studio stops without a clip, the person can click Run again", () => {
  const gone = play([[284, see(true, NONE, "Pause")], [1611, see(false, null, null)]], startWatch(see(false, OLD, "Play")));
  assert.equal(gone.phase, "generating", "the player can be away for a moment");
  const stopped = nextWatch(gone, see(false, null, null), 5000);
  assert.ok(stopped.phase === "ready" && stopped.stopped);
  assert.deepEqual(play([[6000, see(true, STUB, "Pause")], [7000, see(false, FULL, "Play")]], stopped), { phase: "finished", src: FULL });
});

test("only an empty field or Snowgate's own text is replaced without asking", () => {
  assert.equal(canFill("  ", null), true);
  assert.equal(canFill("clip one", "clip one"), true);
  assert.equal(canFill("clip one, edited", "clip one"), false);
  assert.equal(canFill("my own text", null), false);
});

test("a dialog's first voice is speaker 1; a single clip is one line", () => {
  const line = (voice: string) => ({ voice, text: "x" });
  assert.deepEqual(speakersOf([line("Puck"), line("puck"), line("Kore"), line("Puck")]), [1, 1, 2, 1]);
  const job = { id: "1", file: "a.wav", autoRun: false, text: "Hi" };
  assert.deepEqual(linesOf(job), [job]);
  assert.deepEqual(speakersOf(linesOf(job)), [1]);
});
