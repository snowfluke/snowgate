import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { SpeechJobs, SpeechRequestError, SpeechStateError, wavSeconds } from "../../src/aistudio/speech.ts";
import { OutsideFolderError } from "../../src/snowgate/paths.ts";
import { wavOf } from "../helpers/wav.ts";

let folder: string;
let jobs: SpeechJobs;
const clip = () => ({ wav: wavOf(1), voice: "Kore", style: "calm" });

beforeEach(() => {
  folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "sgw-speech-")));
  jobs = new SpeechJobs(folder);
});

test("a delivered clip is saved in the folder, and the job names the voice and style that were used", async () => {
  const job = await jobs.submit({ text: "Hello", out: "audio/hello.wav", autoRun: false });
  assert.equal(job.file, path.join(folder, "audio", "hello.wav"));
  assert.deepEqual(jobs.next(), job);
  const state = await jobs.deliver(job.id, clip());
  assert.deepEqual(state, { kind: "done", file: job.file, seconds: 1, voice: "Kore", style: "calm" });
  assert.deepEqual(fs.readFileSync(job.file), wavOf(1));
  assert.equal(jobs.next(), undefined);
});

test("Run all allows only the clips that waited when the person clicked", async () => {
  const [a, b, done] = [await jobs.submit({ text: "a", out: "a.wav", autoRun: false }), await jobs.submit({ text: "b", out: "b.wav", autoRun: false }), await jobs.submit({ text: "c", out: "c.wav", autoRun: false })];
  assert.deepEqual(jobs.waitingIds(), [a.id, b.id, done.id]);
  const shown = jobs.waitingIds();
  jobs.cancel(done.id);
  const later = await jobs.submit({ text: "d", out: "d.wav", autoRun: false });
  jobs.allowRun([...shown, "unknown"]);
  assert.deepEqual(jobs.waitingIds(), [a.id, b.id, later.id]);
  assert.equal(jobs.next()?.autoRun, true);
  jobs.cancel(a.id);
  assert.equal(jobs.next()?.autoRun, true);
  jobs.cancel(b.id);
  assert.deepEqual(jobs.next(), later);
  assert.equal(later.autoRun, false);
});

test("clips wait in the order they came", async () => {
  const a = await jobs.submit({ text: "a", out: "a.wav", autoRun: false });
  const b = await jobs.submit({ text: "b", out: "b.wav", autoRun: false });
  assert.equal(jobs.next()?.id, a.id);
  jobs.fail(a.id, "no such voice");
  assert.deepEqual(jobs.state(a.id), { kind: "failed", error: "no such voice" });
  assert.equal(jobs.next()?.id, b.id);
});

test("submit refuses a file that is outside the folder, in .git, not .wav, taken, or promised to another clip", async () => {
  await assert.rejects(jobs.submit({ text: "x", out: "../x.wav", autoRun: false }), OutsideFolderError);
  await assert.rejects(jobs.submit({ text: "x", out: ".git/x.wav", autoRun: false }), /inside \.git/);
  await assert.rejects(jobs.submit({ text: "x", out: "x.mp3", autoRun: false }), /must end in \.wav/);
  fs.writeFileSync(path.join(folder, "old.wav"), "mine");
  await assert.rejects(jobs.submit({ text: "x", out: "old.wav", autoRun: false }), /exists already/);
  await jobs.submit({ text: "x", out: "new.wav", autoRun: false });
  await assert.rejects(jobs.submit({ text: "y", out: "new.wav", autoRun: false }), /already waiting/);
  assert.equal(fs.readFileSync(path.join(folder, "old.wav"), "utf8"), "mine");
});

test("a final job takes no more steps, and two deliveries save one file", async () => {
  const job = await jobs.submit({ text: "x", out: "x.wav", autoRun: false });
  const both = await Promise.allSettled([jobs.deliver(job.id, clip()), jobs.deliver(job.id, clip())]);
  assert.deepEqual(both.map((r) => r.status), ["fulfilled", "rejected"]);
  assert.equal(jobs.state(job.id)?.kind, "done");
  assert.throws(() => jobs.cancel(job.id), SpeechStateError);
  assert.throws(() => jobs.fail(job.id, "late"), SpeechStateError);

  const other = await jobs.submit({ text: "y", out: "y.wav", autoRun: false });
  jobs.cancel(other.id);
  await assert.rejects(jobs.deliver(other.id, clip()), SpeechStateError);
  assert.equal(fs.existsSync(other.file), false);
  assert.throws(() => jobs.cancel("unknown"), SpeechStateError);
});

test("a clip that is being saved cannot be failed or cancelled by another tab", async () => {
  const job = await jobs.submit({ text: "x", out: "x.wav", autoRun: false });
  const saving = jobs.deliver(job.id, clip());
  assert.throws(() => jobs.fail(job.id, "skipped"), SpeechStateError);
  assert.throws(() => jobs.cancel(job.id), SpeechStateError);
  assert.equal((await saving).kind, "done");
});

test("a file made while the clip waited is not overwritten; the job fails and says where the clip is", async () => {
  const job = await jobs.submit({ text: "x", out: "x.wav", autoRun: false });
  fs.writeFileSync(job.file, "mine");
  const state = await jobs.deliver(job.id, clip());
  assert.equal(state.kind, "failed");
  assert.match(state.kind === "failed" ? state.error : "", /still in AI Studio/);
  assert.equal(fs.readFileSync(job.file, "utf8"), "mine");
});

test("the stub that AI Studio shows while it streams is refused, and the clip can still be delivered", async () => {
  assert.throws(() => wavSeconds(wavOf(0.07)), /short piece/);
  assert.throws(() => wavSeconds(wavOf(1).subarray(0, 9000)), /not complete/);
  assert.throws(() => wavSeconds(Buffer.from("not audio".repeat(20))), SpeechRequestError);
  const job = await jobs.submit({ text: "x", out: "x.wav", autoRun: false });
  await assert.rejects(jobs.deliver(job.id, { ...clip(), wav: wavOf(0.07) }), SpeechRequestError);
  assert.equal(jobs.state(job.id)?.kind, "waiting");
  assert.equal((await jobs.deliver(job.id, clip())).kind, "done");
});
