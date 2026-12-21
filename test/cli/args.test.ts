import { test } from "node:test";
import assert from "node:assert/strict";
import { parseCliArgs } from "../../src/cli/args.ts";

const USAGE = "Usage: snowgate <folder> [--domain <name>.ngrok-free.app | --cloudflare <hostname> | --random-url]";

test("a folder alone uses the saved tunnel", () => {
  assert.deepEqual(parseCliArgs(["./x"]), { kind: "run", folder: "./x", tunnel: "saved" });
});

test("--random-url asks for a random ngrok URL", () => {
  assert.deepEqual(parseCliArgs(["./x", "--random-url"]), { kind: "run", folder: "./x", tunnel: { kind: "ngrok" } });
});

test("--random-url with --domain or --cloudflare → error with the usage line", () => {
  assert.throws(() => parseCliArgs(["./x", "--random-url", "--domain", "a.ngrok-free.app"]), (err: Error) => err.message.includes(USAGE));
  assert.throws(() => parseCliArgs(["./x", "--random-url", "--cloudflare", "gemini.example.com"]), (err: Error) => err.message.includes(USAGE));
});

test("a folder and an ngrok domain", () => {
  assert.deepEqual(parseCliArgs(["./x", "--domain", "a.ngrok-free.app"]), {
    kind: "run",
    folder: "./x",
    tunnel: { kind: "ngrok", domain: "a.ngrok-free.app" },
  });
});

test("--domain that is not a hostname → error, so it is never saved", () => {
  assert.throws(() => parseCliArgs(["./x", "--domain", "my domain"]), (err: Error) => err.message.includes("is not a hostname"));
  assert.throws(() => parseCliArgs(["./x", "--domain", "localhost"]), (err: Error) => err.message.includes("is not a hostname"));
});

test("a domain pasted with https:// and a trailing slash is cleaned", () => {
  assert.deepEqual(parseCliArgs(["./x", "--domain", "https://a.ngrok-free.app/"]), {
    kind: "run",
    folder: "./x",
    tunnel: { kind: "ngrok", domain: "a.ngrok-free.app" },
  });
});

test("a folder and a Cloudflare hostname", () => {
  assert.deepEqual(parseCliArgs(["./x", "--cloudflare", "https://gemini.awala.my.id/"]), {
    kind: "run",
    folder: "./x",
    tunnel: { kind: "cloudflare", hostname: "gemini.awala.my.id" },
  });
});

test("--domain and --cloudflare together → error with the usage line", () => {
  assert.throws(
    () => parseCliArgs(["./x", "--domain", "a.ngrok-free.app", "--cloudflare", "gemini.awala.my.id"]),
    (err: Error) => err.message.includes(USAGE),
  );
});

test("setup-cloudflare with a hostname", () => {
  assert.deepEqual(parseCliArgs(["setup-cloudflare", "gemini.awala.my.id"]), {
    kind: "setup-cloudflare",
    hostname: "gemini.awala.my.id",
  });
});

test("setup-cloudflare without a hostname, or with a bare word → error", () => {
  assert.throws(() => parseCliArgs(["setup-cloudflare"]), (err: Error) => err.message.includes("setup-cloudflare <hostname>"));
  assert.throws(() => parseCliArgs(["setup-cloudflare", "gemini"]), (err: Error) => err.message.includes("gemini"));
});

test("--version, -v and update", () => {
  assert.deepEqual(parseCliArgs(["--version"]), { kind: "version" });
  assert.deepEqual(parseCliArgs(["-v"]), { kind: "version" });
  assert.deepEqual(parseCliArgs(["update"]), { kind: "update" });
  assert.deepEqual(parseCliArgs(["./update"]), { kind: "run", folder: "./update", tunnel: "saved" });
});

test("--help", () => {
  assert.deepEqual(parseCliArgs(["--help"]), { kind: "help" });
});

test("no folder → error with the usage line", () => {
  assert.throws(() => parseCliArgs([]), (err: Error) => err.message.includes(USAGE));
});

test("two folders or an unknown option → error with the usage line", () => {
  assert.throws(() => parseCliArgs(["a", "b"]), (err: Error) => err.message.includes(USAGE));
  assert.throws(() => parseCliArgs(["a", "--port", "1"]), (err: Error) => err.message.includes(USAGE));
});

test("--aistudio serves the extension, and takes no tunnel flag", () => {
  assert.deepEqual(parseCliArgs(["./x", "--aistudio"]), { kind: "aistudio", folder: "./x" });
  assert.throws(() => parseCliArgs(["./x", "--aistudio", "--cloudflare", "gemini.example.com"]), (err: Error) => err.message.includes("needs no tunnel"));
  assert.throws(() => parseCliArgs(["./x", "--aistudio", "--random-url"]), (err: Error) => err.message.includes("needs no tunnel"));
});

test("--port runs one more Snowgate on that port, over ngrok, without the saved tunnel (issue #20)", () => {
  assert.deepEqual(parseCliArgs(["./b", "--port", "8002", "--domain", "b.ngrok-free.app"]), {
    kind: "run_on_port",
    folder: "./b",
    port: 8002,
    tunnel: { kind: "ngrok", domain: "b.ngrok-free.app" },
  });
  // Without a tunnel flag it gets a random URL, never the saved tunnel of the first Snowgate.
  assert.deepEqual(parseCliArgs(["./b", "--port", "8002"]), { kind: "run_on_port", folder: "./b", port: 8002, tunnel: { kind: "ngrok" } });
  // Port 8000 is the usual start.
  assert.deepEqual(parseCliArgs(["./a", "--port", "8000"]), { kind: "run", folder: "./a", tunnel: "saved" });
});

test("--port refuses Cloudflare, AI Studio's port, --aistudio and a port that is not a number in range", () => {
  assert.throws(() => parseCliArgs(["./b", "--port", "8002", "--cloudflare", "b.example.com"]), (err: Error) => err.message.includes("Cloudflare runs only on port 8000"));
  assert.throws(() => parseCliArgs(["./b", "--port", "8001"]), (err: Error) => err.message.includes("8001 is for --aistudio"));
  assert.throws(() => parseCliArgs(["./b", "--aistudio", "--port", "8002"]), (err: Error) => err.message.includes("--aistudio always uses port 8001"));
  // Node's parser refuses -1 itself, as an option instead of a value.
  assert.throws(() => parseCliArgs(["./b", "--port", "-1"]));
  for (const bad of ["80", "70000", "8002x", ""]) {
    assert.throws(() => parseCliArgs(["./b", "--port", bad]), (err: Error) => err.message.includes("is not a port"), bad);
  }
});

test("speak: a text with its options, or nothing at all to be asked", () => {
  assert.deepEqual(parseCliArgs(["speak", "Hello there", "--out", "a.wav", "--voice", "Kore", "--style", "calm"]), { kind: "speak", text: "Hello there", out: "a.wav", voice: "Kore", style: "calm" });
  const nothing = { kind: "speak", text: undefined, out: undefined, voice: undefined, style: undefined };
  assert.deepEqual(parseCliArgs(["speak", "Hi"]), { ...nothing, text: "Hi" });
  assert.deepEqual(parseCliArgs(["speak"]), nothing);
  assert.deepEqual(parseCliArgs(["speak", "--voice", "Kore"]), { ...nothing, voice: "Kore" });
  assert.deepEqual(parseCliArgs(["speak", "--help"]), { kind: "speak_help" });
  assert.throws(() => parseCliArgs(["speak", "--out", "a.wav"]), /what to say in a\.wav/);
  assert.throws(() => parseCliArgs(["speak", " "]), /text is empty/);
  assert.throws(() => parseCliArgs(["speak", "Hello", "there"]), /one pair of quotes/);
  assert.throws(() => parseCliArgs(["./x", "--voice", "Kore"]));
  // A folder with that name.
  assert.deepEqual(parseCliArgs(["./speak"]), { kind: "run", folder: "./speak", tunnel: "saved" });
});

test("receiver takes an optional folder and no options, and a folder with that name is ./receiver", () => {
  assert.deepEqual(parseCliArgs(["receiver"]), { kind: "receiver", folder: undefined });
  assert.deepEqual(parseCliArgs(["receiver", "./x"]), { kind: "receiver", folder: "./x" });
  assert.throws(() => parseCliArgs(["receiver", "./x", "./y"]), /only one folder/);
  assert.throws(() => parseCliArgs(["receiver", "--aistudio"]), /no options/);
  assert.deepEqual(parseCliArgs(["./receiver"]), { kind: "run", folder: "./receiver", tunnel: "saved" });
});

test("speak --dialog takes a script instead of a text", () => {
  assert.deepEqual(parseCliArgs(["speak", "--dialog", "scene.txt", "--out", "s.wav"]), { kind: "speak_dialog", script: "scene.txt", out: "s.wav" });
  assert.throws(() => parseCliArgs(["speak", "Hi", "--dialog", "scene.txt"]), /in the file/);
  assert.throws(() => parseCliArgs(["speak", "--dialog", "scene.txt", "--voice", "Kore"]), /in the file/);
});
