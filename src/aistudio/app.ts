// The local endpoint the Snowgate browser extension calls from Google AI
// Studio. It listens on 127.0.0.1 only, never behind a tunnel, and every
// request must carry the key that Snowgate printed at start.
//
// Three checks, each for a different attacker on this computer:
//   Host    a web page that uses DNS rebinding to reach 127.0.0.1
//   Origin  a web page in the browser (pages send their origin; the extension sends chrome-extension://)
//   key     any other program that can reach the port
import crypto from "node:crypto";
import express from "express";
import { z } from "zod";
import type { SnowgateDeps } from "../snowgate/deps.ts";
import { OutsideFolderError } from "../snowgate/paths.ts";
import { OnceByTurn } from "./onceByTurn.ts";
import { MAX_DIALOG_VOICES, SpeechJobs, SpeechRequestError, SpeechStateError } from "./speech.ts";
import { approve, callTool, listDeclarations, systemInstructions, type CallOutcome } from "./tools.ts";

const MAX_BODY = "20mb";
// AI Studio's audio is 48 kB per second, a third more as base64: about 16 minutes.
const MAX_AUDIO_BODY = "64mb";
const BEARER = /^Bearer (\S+)$/;
const EXTENSION_ORIGIN = /^chrome-extension:\/\/[a-z]+$/;

// turnId is AI Studio's id for the call's chat turn, such as turn-14DC916F-….
const TurnId = z.string().min(1).max(100);
const CallBody = z.object({ turnId: TurnId, name: z.string().min(1), args: z.record(z.string(), z.unknown()) });
const ApproveBody = z.object({ turnId: TurnId, command: z.string().min(1) });
// AI Studio's style box takes one line, and Enter ends it.
const OneLine = z.string().trim().min(1).max(500).regex(/^[^\r\n]*$/, "must be one line");
const MAX_CHARACTERS = 5000;
const Target = { out: z.string().min(1), autoRun: z.boolean().default(false) };
const TextBody = z.object({ text: z.string().trim().min(1).max(MAX_CHARACTERS), voice: OneLine.optional(), style: OneLine.optional(), ...Target });
const DialogBody = z.object({
  lines: z
    .array(z.object({ text: z.string().trim().min(1), voice: OneLine, style: OneLine.optional() }))
    .min(1)
    .max(50, "a dialog can have at most 50 lines")
    .refine((lines) => lines.reduce((n, l) => n + l.text.length, 0) <= MAX_CHARACTERS, `a dialog can have at most ${MAX_CHARACTERS} characters`)
    .refine((lines) => new Set(lines.map((l) => l.voice.toLowerCase())).size <= MAX_DIALOG_VOICES, `a dialog can have at most ${MAX_DIALOG_VOICES} voices`),
  ...Target,
});
const AudioBody = z.object({ wav: z.base64(), voice: z.string(), style: z.string() });
const AllowBody = z.object({ ids: z.array(z.uuid()).min(1) });
const RefusedBody = z.object({ reason: z.string().max(500), clips: z.number().int().min(0), minutes: z.number().int().min(0) });
const FailBody = z.object({ error: z.string().min(1).max(2000) });

function sameKey(given: string, key: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(key);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

type Access = { key: string; port: number; log: (line: string) => void };

// An app with the three checks above and nothing else yet.
function guardedApp(opts: Access): express.Express {
  const app = express();
  app.disable("x-powered-by");
  const host = `127.0.0.1:${opts.port}`;
  let toldWrongKey = false;

  app.use((req, res, next) => {
    const origin = req.headers.origin;
    if (req.headers.host !== host) {
      res.status(403).json({ error: "wrong_host" });
      return;
    }
    if (origin !== undefined && !EXTENSION_ORIGIN.test(origin)) {
      opts.log(`AI Studio endpoint: refused a request from ${origin}`);
      res.status(403).json({ error: "wrong_origin" });
      return;
    }
    const given = BEARER.exec(req.headers.authorization ?? "")?.[1];
    if (given === undefined || !sameKey(given, opts.key)) {
      // The extension asks every 2 s, so the same line would fill the terminal.
      if (!toldWrongKey) opts.log("AI Studio endpoint: refused a request with a wrong key. If it is the Snowgate extension, paste the key from ~/.snowgate/aistudio-key into it.");
      toldWrongKey = true;
      res.status(401).json({ error: "wrong_key" });
      return;
    }
    next();
  });
  return app;
}

// For `snowgate speak` on its own: speech clips, and no tool of Snowgate's.
export function createSpeechApp(opts: Access & { folder: string }): express.Express {
  const app = guardedApp(opts);
  // The extension asks for this to see that Snowgate runs; no tools means speech only.
  app.get("/aistudio/declarations", (_req, res) => {
    res.json({ folder: opts.folder, declarations: [], changes: [], instructions: "" });
  });
  addSpeechRoutes(app, opts.folder, opts.log);
  addErrorHandler(app, opts.log);
  return app;
}

export function createAiStudioApp(opts: Access & { deps: SnowgateDeps }): express.Express {
  const { deps } = opts;
  const calls = new OnceByTurn<CallOutcome>();
  const approvals = new OnceByTurn<CallOutcome>();
  const app = guardedApp(opts);

  app.get("/aistudio/declarations", async (_req, res, next) => {
    try {
      const [{ declarations, changes }, instructions] = await Promise.all([listDeclarations(deps), systemInstructions(deps)]);
      res.json({ folder: deps.folder, declarations, changes, instructions });
    } catch (err) {
      next(err);
    }
  });

  app.post("/aistudio/call", express.json({ limit: MAX_BODY }), async (req, res, next) => {
    const body = CallBody.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ error: "invalid_request" });
      return;
    }
    try {
      const { turnId, name, args } = body.data;
      res.json(await calls.run(turnId, () => callTool(deps, name, args)));
    } catch (err) {
      next(err);
    }
  });

  app.post("/aistudio/approve", express.json(), async (req, res, next) => {
    const body = ApproveBody.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ error: "invalid_request" });
      return;
    }
    try {
      const { turnId, command } = body.data;
      res.json(await approvals.run(turnId, async () => ({ kind: "answer", response: await approve(deps, command) })));
    } catch (err) {
      next(err);
    }
  });

  addSpeechRoutes(app, deps.folder, opts.log);
  addErrorHandler(app, opts.log);
  return app;
}

// The extension's page asks for the next clip every 2 s while it is visible.
const PAGE_OPEN_MS = 6000;

function addSpeechRoutes(app: express.Express, folder: string, log: (line: string) => void): void {
  const speech = new SpeechJobs(folder);
  let pageSeenAt = 0;

  // From `snowgate speak`.
  app.post("/aistudio/speech", express.json(), async (req, res, next) => {
    const body = (typeof req.body === "object" && req.body !== null && "lines" in req.body ? DialogBody : TextBody).safeParse(req.body);
    if (!body.success) {
      const issue = body.error.issues[0];
      res.status(400).json({ error: `${issue?.path.join(".") || "The request"}: ${issue?.message ?? "not valid"}` });
      return;
    }
    try {
      const job = await speech.submit(body.data);
      log(`speak: waiting for Run in AI Studio (${"lines" in job ? `${job.lines.length} lines` : `${job.text.length} characters`} → ${job.file})`);
      res.status(201).json({ id: job.id, file: job.file });
    } catch (err) {
      next(err);
    }
  });

  // For speak: pageOpen tells whether anybody can click Run now.
  app.get("/aistudio/speech", (_req, res) => {
    res.json({ folder, pageOpen: Date.now() - pageSeenAt < PAGE_OPEN_MS, dialogs: true });
  });

  // The extension asks for this every few seconds, so it writes no log line.
  app.get("/aistudio/speech/next", (req, res) => {
    if (req.query.dialogs !== "1") speech.failDialogs("The Snowgate extension is too old for dialogs. Update it from the release page, then ask again.");
    pageSeenAt = Date.now();
    res.json({ job: speech.next() ?? null, waiting: speech.waitingIds() });
  });

  app.post("/aistudio/speech/allow", express.json(), (req, res) => {
    const body = AllowBody.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ error: "invalid_request" });
      return;
    }
    speech.allowRun(body.data.ids);
    log(`speak: you allowed ${body.data.ids.length} clips`);
    res.json({});
  });

  app.get("/aistudio/speech/:id", (req, res) => {
    const state = speech.state(req.params.id);
    if (!state) {
      res.status(404).json({ error: "Snowgate does not know this clip. It was perhaps restarted." });
      return;
    }
    res.json(state);
  });

  app.post("/aistudio/speech/:id/audio", express.json({ limit: MAX_AUDIO_BODY }), async (req, res, next) => {
    const body = AudioBody.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ error: "invalid_request" });
      return;
    }
    try {
      const { wav, voice, style } = body.data;
      const id = String(req.params.id);
      const state = await speech.deliver(id, { wav: Buffer.from(wav, "base64"), voice, style });
      log(state.kind === "done" ? `speak: saved ${state.file} (${state.seconds.toFixed(1)} s)` : `speak: ${speech.fileOf(id)}: ${state.kind === "failed" ? state.error : state.kind}`);
      res.json(state);
    } catch (err) {
      next(err);
    }
  });

  app.post("/aistudio/speech/:id/fail", express.json(), (req, res) => {
    const body = FailBody.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ error: "invalid_request" });
      return;
    }
    const id = String(req.params.id);
    const state = speech.fail(id, body.data.error);
    log(`speak: ${speech.fileOf(id)}: ${body.data.error}`);
    res.json(state);
  });

  // Only a line in the terminal: the clip keeps waiting for the person's next Run.
  app.post("/aistudio/speech/:id/refused", express.json(), (req, res) => {
    const body = RefusedBody.safeParse(req.body);
    if (!body.success) {
      res.status(400).json({ error: "invalid_request" });
      return;
    }
    const { reason, clips, minutes } = body.data;
    log(`speak: ${speech.fileOf(req.params.id)}: AI Studio made no clip (${reason}) after ${clips} clips in ${minutes} min on this page`);
    res.json({});
  });

  app.delete("/aistudio/speech/:id", (req, res) => {
    res.json(speech.cancel(req.params.id));
    log(`speak: ${speech.fileOf(req.params.id)}: cancelled`);
  });
}

function addErrorHandler(app: express.Express, log: (line: string) => void): void {
  const onError: express.ErrorRequestHandler = (err: { status?: number; statusCode?: number; message?: string }, req, res, _next) => {
    // These messages are written for the person who asked for the clip.
    if (err instanceof SpeechRequestError || err instanceof SpeechStateError || err instanceof OutsideFolderError) {
      res.status(err instanceof SpeechStateError ? 409 : 400).json({ error: err.message });
      return;
    }
    const status = err.status ?? err.statusCode ?? 500;
    log(`AI Studio endpoint: ${req.method} ${req.path} error ${status}: ${err.message ?? "unknown error"}`);
    if (res.headersSent) {
      res.destroy();
      return;
    }
    res.status(status).json({ error: status >= 500 ? "server_error" : "invalid_request" });
  };
  app.use(onError);
}
