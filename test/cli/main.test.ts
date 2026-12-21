// Runs the real CLI with a fake ngrok on PATH, to check what a person sees
// when ngrok fails. Needs ports 8000, 8001 and 8012 free, like the CLI itself.
import { test } from "node:test";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { processesWith } from "../helpers/processes.ts";
import { wavOf } from "../helpers/wav.ts";

const MAIN = fileURLToPath(new URL("../../src/cli/main.ts", import.meta.url));
const FAKE_NGROK_DIR = fileURLToPath(new URL("../fixtures/fake-ngrok", import.meta.url));
// The fake ngrok is a sh script, and spawn("ngrok") on Windows runs only an
// .exe; the timeout kill also needs Unix process groups.
const UNIX_ONLY = process.platform === "win32" ? "needs a sh script and process groups" : false;

type Run = { code: number | null; output: string; ms: number };

function runCli(
  mode: "dies" | "refuses" | "stays",
  timeoutMs: number,
  whileRunning?: (pid: number, output: string) => void,
  opts: { args?: string[]; home?: string } = {},
): Promise<Run> {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), "sgg-cli-"));
  const home = opts.home ?? fs.mkdtempSync(path.join(os.tmpdir(), "sgg-home-"));
  const started = Date.now();
  const child = spawn(process.execPath, [MAIN, folder, ...(opts.args ?? [])], {
    env: {
      ...process.env,
      PATH: `${FAKE_NGROK_DIR}:${process.env.PATH}`,
      NGROK_AUTHTOKEN: "fake",
      HOME: home,
      FAKE_NGROK_MODE: mode,
    },
    stdio: ["ignore", "pipe", "pipe"],
    // Its own process group, so a timeout can kill the CLI and its children;
    // a child left alive would hold the pipes open and hang this test.
    detached: true,
  });
  let output = "";
  child.stdout.on("data", (d) => {
    output += d;
    if (whileRunning && output.includes("is running")) {
      const act = whileRunning;
      whileRunning = undefined;
      act(child.pid!, output);
    }
  });
  child.stderr.on("data", (d) => (output += d));
  return new Promise((resolve) => {
    const timer = setTimeout(() => process.kill(-child.pid!, "SIGKILL"), timeoutMs);
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, output, ms: Date.now() - started });
    });
  });
}

test("ngrok dying while the CLI starts → the CLI says so and exits 1", { skip: UNIX_ONLY }, async () => {
  const { code, output } = await runCli("dies", 15_000);
  assert.equal(code, 1, output);
  assert.match(output, /ngrok stopped unexpectedly/);
});

test("ngrok reporting ERR_NGROK_108 → the CLI exits 1 at once with ngrok's reason", { skip: UNIX_ONLY }, async () => {
  const { code, output, ms } = await runCli("refuses", 15_000);
  assert.equal(code, 1, output);
  assert.match(output, /ERR_NGROK_108/);
  assert.doesNotMatch(output, /internet connection/);
  assert.ok(ms < 8_000, `took ${ms} ms`);
});

// On Windows, Ctrl+C reaches every process in the console, and a child can exit
// (with a code, not a signal) just before the CLI sees the Ctrl+C itself.
test("a tunnel that exits just before Ctrl+C reaches the CLI is a normal stop", { skip: UNIX_ONLY }, async () => {
  const { code, output } = await runCli("stays", 20_000, (pid) => {
    // Only the fake ngrok this test started: its command line names the fixture.
    for (const p of processesWith(path.join(FAKE_NGROK_DIR, "ngrok"))) process.kill(p, "SIGTERM");
    setTimeout(() => process.kill(pid, "SIGINT"), 100);
  });
  assert.equal(code, 0, output);
  assert.doesNotMatch(output, /stopped unexpectedly/);
});

const stopWhenRunning = (pid: number) => process.kill(pid, "SIGINT");

function savedConfig(home: string): string {
  return path.join(home, ".snowgate", "config.json");
}

test("a run with --domain saves it, and the next run without a flag uses it", { skip: UNIX_ONLY }, async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "sgg-home-"));
  const first = await runCli("stays", 20_000, stopWhenRunning, { home, args: ["--domain", "saved.ngrok-free.app"] });
  assert.equal(first.code, 0, first.output);
  assert.deepEqual(JSON.parse(fs.readFileSync(savedConfig(home), "utf8")), {
    version: 1,
    tunnel: { kind: "ngrok", domain: "saved.ngrok-free.app" },
  });

  const second = await runCli("stays", 20_000, stopWhenRunning, { home });
  assert.equal(second.code, 0, second.output);
  const used = second.output.indexOf("Using the saved domain saved.ngrok-free.app.");
  assert.ok(used >= 0, second.output);
  assert.ok(used < second.output.indexOf("Starting."), second.output);
});

test("a run that fails does not save", { skip: UNIX_ONLY }, async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "sgg-home-"));
  const { code, output } = await runCli("refuses", 15_000, undefined, { home, args: ["--domain", "bad.ngrok-free.app"] });
  assert.equal(code, 1, output);
  assert.equal(fs.existsSync(savedConfig(home)), false);
});

test("a bad config.json stops the start with a fix", { skip: UNIX_ONLY }, async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "sgg-home-"));
  fs.mkdirSync(path.join(home, ".snowgate"));
  fs.writeFileSync(savedConfig(home), "{");
  const { code, output } = await runCli("stays", 15_000, undefined, { home });
  assert.equal(code, 1, output);
  assert.match(output, /not valid JSON/);
  assert.match(output, /delete it/);
});

test("closing the terminal (SIGHUP) runs the same shutdown as Ctrl+C", { skip: UNIX_ONLY }, async () => {
  // --aistudio starts no tunnel, so only Snowgate's own shutdown runs. Without
  // a SIGHUP handler Node dies by the signal and has no exit code.
  const run = await runCli("stays", 20_000, (pid) => process.kill(pid, "SIGHUP"), { args: ["--aistudio"] });
  assert.equal(run.code, 0, run.output);
  assert.match(run.output, /Snowgate is running for Google AI Studio/);
});

test("--port serves on that port and leaves the saved tunnel alone (issue #20)", { skip: UNIX_ONLY }, async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "sgg-home-"));
  fs.mkdirSync(path.dirname(savedConfig(home)), { recursive: true });
  const saved = JSON.stringify({ version: 1, tunnel: { kind: "ngrok", domain: "saved.ngrok-free.app" } });
  fs.writeFileSync(savedConfig(home), saved);
  let served: number | undefined;
  const run = await runCli(
    "stays",
    20_000,
    (pid) => {
      void fetch("http://127.0.0.1:8012/.well-known/oauth-authorization-server")
        .then((r) => (served = r.status))
        .finally(() => process.kill(pid, "SIGINT"));
    },
    { home, args: ["--port", "8012"] },
  );
  assert.equal(run.code, 0, run.output);
  assert.equal(served, 200, run.output);
  assert.doesNotMatch(run.output, /saved domain/);
  assert.equal(fs.readFileSync(savedConfig(home), "utf8"), saved);
});

type Clip = { id: string; text: string; voice?: string; style?: string; file: string; autoRun: boolean };

// The browser extension's part: takes each clip and brings one second of audio.
function fakeExtension(home: string): { clips: Clip[]; stop: () => void } {
  const clips: Clip[] = [];
  let on = true;
  void (async () => {
    const base = "http://127.0.0.1:8001/aistudio/speech";
    while (on) {
      await new Promise((r) => setTimeout(r, 50));
      try {
        const key = fs.readFileSync(path.join(home, ".snowgate", "aistudio-key"), "utf8").trim();
        const headers = { authorization: `Bearer ${key}`, "content-type": "application/json" };
        const { job } = (await (await fetch(`${base}/next`, { headers })).json()) as { job: Clip | null };
        if (!job) continue;
        clips.push(job);
        await fetch(`${base}/${job.id}/audio`, { method: "POST", headers, body: JSON.stringify({ wav: wavOf(1).toString("base64"), voice: job.voice ?? "Fola", style: job.style ?? "" }) });
      } catch {
        // Snowgate is not up yet, or stops.
      }
    }
  })();
  return { clips, stop: () => (on = false) };
}

type Speaker = { out: () => string; errors: () => string; say: (text: string) => void; interrupt: () => void; kill: () => void; end: () => void; done: Promise<number | null> };

function spawnSpeaker(args: string[], cwd: string, home: string): Speaker {
  const child = spawn(process.execPath, args, { cwd, env: { ...process.env, HOME: home, USERPROFILE: home }, stdio: ["pipe", "pipe", "pipe"] });
  let out = "";
  let errors = "";
  child.stdout.on("data", (d) => (out += d));
  child.stderr.on("data", (d) => (errors += d));
  return {
    out: () => out,
    errors: () => errors,
    say: (text) => void child.stdin.write(text),
    interrupt: () => void child.kill("SIGINT"),
    kill: () => void child.kill("SIGKILL"),
    end: () => void child.stdin.end(),
    done: new Promise((resolve) => child.on("close", resolve)),
  };
}

async function until(what: string, check: () => boolean, detail: () => string): Promise<void> {
  for (let i = 0; i < 200; i++) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 50));
  }
  assert.fail(`waited for ${what}:\n${detail()}`);
}

test("speak asks for clips one after another, and serves an agent's clip at the same time", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "sgg-home-"));
  const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "sgg-speak-")));

  // Asking needs a terminal, so an agent never hangs on a question.
  const asked = spawnSpeaker([MAIN, "speak"], folder, home);
  assert.equal(await asked.done, 1);
  assert.match(asked.errors(), /Tell me what to say/);

  const extension = fakeExtension(home);
  const session = `const { runSpeakSession } = await import(${JSON.stringify(new URL("../../src/cli/speakSession.ts", import.meta.url).href)}); process.exitCode = await runSpeakSession({ voice: undefined, style: undefined });`;
  const person = spawnSpeaker(["--input-type=module", "-e", session], folder, home);
  let from = 0;
  const reply = async (question: string, answer: string) => {
    await until(question, () => person.out().indexOf(question, from) >= 0, () => person.out() + person.errors());
    from = person.out().indexOf(question, from) + question.length;
    person.say(answer);
  };
  try {
    await reply("Text: ", "Hello from\nmy project\n"); // pasted, so two lines at once
    await reply("Voice [as in AI Studio]", "?\n");
    await reply("Kore (firm)", "");
    await reply("Voice [as in AI Studio]: ", "Kore\n");
    await reply("Style [none]", "calm\n");
    await reply("File [hello-from-my-project.wav]: ", "\n");
    await reply(path.join(folder, "hello-from-my-project.wav"), "");

    // The same text again, without the style, under a name that is taken.
    await reply("Text [the same again]: ", "\n");
    await reply("Voice [Kore]", "\n");
    await reply("Style [calm] (- for none): ", "-\n");
    await reply("File [hello-from-my-project-2.wav]: ", "hello-from-my-project\n");
    await reply("exists already", "");

    const agent = spawnSpeaker([MAIN, "speak", "From an agent"], folder, home);
    assert.equal(await agent.done, 0, agent.errors());
    assert.equal(agent.out(), `${path.join(folder, "from-an-agent.wav")}\n`);
    assert.match(agent.errors(), /Saved 1\.0 s of speech\. Voice: Fola\. Style: none\./);
    await reply("saved", ""); // the person sees the agent's clip

    person.end();
    assert.equal(await person.done, 0, person.errors());
  } finally {
    extension.stop();
    person.end();
  }
  assert.deepEqual(
    extension.clips.map(({ text, voice, style, file, autoRun }) => ({ text, voice, style, file: path.basename(file), autoRun })),
    [
      { text: "Hello from\nmy project", voice: "Kore", style: "calm", file: "hello-from-my-project.wav", autoRun: true },
      { text: "From an agent", voice: undefined, style: undefined, file: "from-an-agent.wav", autoRun: false },
    ],
  );
  assert.deepEqual(fs.readdirSync(folder).sort(), ["from-an-agent.wav", "hello-from-my-project.wav"]);
});

test("an agent's speak is its own receiver when none runs", async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "sgg-home-"));
  const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "sgg-speak-")));
  const extension = fakeExtension(home);
  try {
    const agent = spawnSpeaker([MAIN, "speak", "Alone"], folder, home);
    assert.equal(await agent.done, 0, agent.errors());
    assert.equal(agent.out(), `${path.join(folder, "alone.wav")}\n`);
    assert.match(agent.errors(), /this command is the receiver until the clip is saved/);
    // The key would end up in the agent's log.
    assert.ok(!agent.errors().includes(fs.readFileSync(path.join(home, ".snowgate", "aistudio-key"), "utf8").trim()));
    assert.equal(extension.clips[0]?.autoRun, false);
  } finally {
    extension.stop();
  }
});

test("a receiver keeps an agent's clip after the agent is gone, and there is only one", { skip: UNIX_ONLY }, async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "sgg-home-"));
  const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "sgg-speak-")));
  const receiver = spawnSpeaker([MAIN, "receiver"], folder, home);
  let extension: ReturnType<typeof fakeExtension> | undefined;
  try {
    await until("the receiver", () => /receiver is running/.test(receiver.out()), () => receiver.out() + receiver.errors());
    const second = spawnSpeaker([MAIN, "receiver"], home, home);
    assert.equal(await second.done, 1);
    assert.match(second.errors(), /A receiver runs already, for /);

    const agent = spawnSpeaker([MAIN, "speak", "Late clip"], folder, home);
    await until("the clip", () => /waits for a click/.test(agent.errors()), () => agent.errors());
    agent.kill();
    await agent.done;
    assert.ok(!fs.existsSync(path.join(folder, "late-clip.wav")));
    extension = fakeExtension(home);
    await until("the file", () => /saved .*late-clip\.wav/.test(receiver.out()), () => receiver.out());
    assert.deepEqual(fs.readdirSync(folder), ["late-clip.wav"]);
  } finally {
    extension?.stop();
    receiver.interrupt();
  }
  assert.equal(await receiver.done, 0, receiver.errors());
});

test("receiver <folder> saves there and nowhere else, and refuses a folder that is not one", { skip: UNIX_ONLY }, async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "sgg-home-"));
  const elsewhere = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "sgg-elsewhere-")));
  const clips = path.join(elsewhere, "clips");
  fs.mkdirSync(clips);
  fs.writeFileSync(path.join(elsewhere, "notes.txt"), "");

  const missing = spawnSpeaker([MAIN, "receiver", "./missing"], elsewhere, home);
  assert.equal(await missing.done, 1);
  assert.match(missing.errors(), /missing does not exist\. Check the path/);
  const file = spawnSpeaker([MAIN, "receiver", "notes.txt"], elsewhere, home);
  assert.equal(await file.done, 1);
  assert.match(file.errors(), /is a file, not a folder/);

  const receiver = spawnSpeaker([MAIN, "receiver", "clips"], elsewhere, home);
  const extension = fakeExtension(home);
  try {
    await until("the receiver", () => receiver.out().includes(`Clips are saved in ${clips}`), () => receiver.out() + receiver.errors());
    const inside = spawnSpeaker([MAIN, "speak", "Inside"], clips, home);
    assert.equal(await inside.done, 0, inside.errors());
    // The folder where the receiver was started is not the shared one.
    const outside = spawnSpeaker([MAIN, "speak", "Outside"], elsewhere, home);
    assert.equal(await outside.done, 1);
    assert.match(outside.errors(), /outside the shared folder/);
    assert.deepEqual(fs.readdirSync(clips), ["inside.wav"]);
  } finally {
    extension.stop();
    receiver.interrupt();
  }
  assert.equal(await receiver.done, 0, receiver.errors());
});

test("speak also uses a Snowgate that runs with --aistudio, and Ctrl+C cancels the clip", { skip: UNIX_ONLY }, async () => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), "sgg-home-"));
  let agent: Speaker | undefined;
  let code: number | null | undefined;
  const run = await runCli(
    "stays",
    20_000,
    (pid, output) => {
      const folder = /^Folder: (.+)$/m.exec(output)?.[1] ?? "";
      agent = spawnSpeaker([MAIN, "speak", "Hello"], folder, home);
      void until("the clip", () => /waits for a click/.test(agent!.errors()) && /not open or not visible/.test(agent!.errors()), () => agent!.errors())
        .then(() => new Promise((r) => setTimeout(r, 200)))
        .then(() => agent!.interrupt())
        .then(() => agent!.done)
        .then((c) => (code = c))
        .finally(() => process.kill(pid, "SIGINT"));
    },
    { home, args: ["--aistudio"] },
  );
  assert.equal(code, 130, `${agent?.errors()}\n${run.output}`);
  assert.match(run.output, /hello\.wav: cancelled/);
});
