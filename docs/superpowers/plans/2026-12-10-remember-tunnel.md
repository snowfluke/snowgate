# Remember the Tunnel Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `snowgate <folder>` reuses the last tunnel (ngrok domain or Cloudflare hostname) that started, so the flag is needed only once.

**Architecture:** A new `src/cli/config.ts` reads and writes `~/.snowgate/config.json` and decides the tunnel for a run (`chooseTunnel`). `args.ts` stops defaulting to ngrok: with no tunnel flag it returns `"saved"`, and a new `--random-url` flag asks for a random ngrok URL. `main.ts` loads the saved tunnel, chooses, prints the choice, and saves it after the server is up.

**Tech Stack:** TypeScript run by Node 22+ (`node --test`, type stripping), no new dependencies.

**Spec:** `docs/superpowers/specs/2026-12-10-remember-tunnel-design.md`

## Global Constraints

- File: `~/.snowgate/config.json`, written with `writePrivateFile` from `src/privateFile.ts`.
- Shape: `{ "version": 1, "tunnel": { "kind": "ngrok", "domain": "..." } }` or `{ "version": 1, "tunnel": { "kind": "cloudflare", "hostname": "..." } }`.
- Order: a flag (`--domain`, `--cloudflare`, `--random-url`) > the saved tunnel > a random ngrok URL.
- `--random-url` cannot be used with `--domain` or `--cloudflare`, and never changes the saved file.
- Save only after the tunnel and the server started; a run without a tunnel flag never writes the file.
- Line printed when the saved tunnel is used, before `Starting. This takes a few seconds.`: `Using the saved domain <domain>. To use another one, pass --domain, --cloudflare or --random-url.` (for Cloudflare: `Using the saved Cloudflare hostname <hostname>. ...` with the same second sentence).
- User-facing text follows the README's style: short active sentences, a `Fix:`-style instruction for every problem.
- Commit messages in English, conventional prefix (`feat:`, `docs:`, `test:`), no AI attribution lines.
- Tests run with `node --test --test-timeout=30000 <file>`. On Windows run the full suite with `C:\Windows\System32` first on PATH, because Git Bash's GNU tar breaks `test/cli/update.test.ts` (unrelated to this change).

## Review Focus

1. A hand-edited `config.json` with valid JSON but the wrong shape (`version: 2`, no `tunnel`, `domain: 5`, `"https://x/"` as hostname) → Snowgate does not start and names the file and how to fix it; it never passes the value to ngrok.
2. Saving fails (the folder is read-only, disk full) → Snowgate keeps running and prints one warning line; Gemini is not cut off for a convenience file.
3. A missing `config.json` (first run, or after the person deleted it) → behaves exactly as before this change: random ngrok URL plus the existing static-domain hint.
4. A saved Cloudflare hostname on a computer where cloudflared is not set up → the existing preflight `Fix: Run: snowgate setup-cloudflare <hostname>` appears, after the "Using the saved" line, so the person sees where the hostname came from.
5. `--random-url` after a saved domain → this run uses a random URL, and the next run without flags still uses the saved domain.

---

### Task 1: The config file

**Files:**
- Create: `src/cli/config.ts`
- Test: `test/cli/config.test.ts`

**Interfaces:**
- Consumes: `TunnelChoice` from `src/tunnel/tunnel.ts`; `writePrivateFile(filePath: string, text: string): void` from `src/privateFile.ts`.
- Produces:
  - `export const CONFIG_PATH: string` = `path.join(os.homedir(), ".snowgate", "config.json")`
  - `export type SavedTunnel = { kind: "ngrok"; domain: string } | { kind: "cloudflare"; hostname: string }`
  - `export function loadSavedTunnel(filePath: string): SavedTunnel | undefined` — `undefined` when the file does not exist; throws `Error` for bad JSON or a bad shape.
  - `export function saveTunnel(filePath: string, tunnel: SavedTunnel): void`

- [ ] **Step 1: Write the failing tests** in `test/cli/config.test.ts`, each in its own `fs.mkdtempSync(path.join(os.tmpdir(), "sgg-config-"))` folder:
  - `"a missing file → undefined"`: `assert.equal(loadSavedTunnel(join(dir, "config.json")), undefined)`.
  - `"an ngrok domain and a Cloudflare hostname round-trip"`: `saveTunnel(f, { kind: "ngrok", domain: "a.ngrok-free.app" })` then `assert.deepEqual(loadSavedTunnel(f), { kind: "ngrok", domain: "a.ngrok-free.app" })`; same for `{ kind: "cloudflare", hostname: "gemini.example.com" }`; and `assert.deepEqual(JSON.parse(fs.readFileSync(f, "utf8")), { version: 1, tunnel: { kind: "cloudflare", hostname: "gemini.example.com" } })`.
  - `"saving creates the folder"`: `saveTunnel(join(dir, "sub", "config.json"), ...)` does not throw and the file exists.
  - `"bad JSON → an error that names the file and says to fix or delete it"`: write `"{"`; `assert.throws(() => loadSavedTunnel(f), (e: Error) => e.message.includes(f) && /not valid JSON/.test(e.message) && /delete it/.test(e.message))`.
  - `"a wrong shape → the same kind of error"`: for each of `{ version: 2, tunnel: { kind: "ngrok", domain: "a.ngrok-free.app" } }`, `{ version: 1 }`, `{ version: 1, tunnel: { kind: "ngrok", domain: 5 } }`, `{ version: 1, tunnel: { kind: "cloudflare", hostname: "https://x/" } }`, `{ version: 1, tunnel: { kind: "ftp", host: "a.b" } }`: `assert.throws(..., (e: Error) => e.message.includes(f) && /delete it/.test(e.message))`.

- [ ] **Step 2: Run the tests and see them fail**

Run: `node --test --test-timeout=30000 test/cli/config.test.ts`
Expected: FAIL, `Cannot find module` for `src/cli/config.ts`.

- [ ] **Step 3: Implement `src/cli/config.ts`**

Error messages: bad JSON → `The settings file <file> is not valid JSON (<parser message>). Fix it, or delete it to choose the tunnel again with --domain or --cloudflare.`; wrong shape → `The settings file <file> has an unknown format. Fix it, or delete it to choose the tunnel again with --domain or --cloudflare.` A domain or hostname is valid only if it matches `/^[a-z0-9-]+(\.[a-z0-9-]+)+$/i` (the `HOSTNAME` pattern in `args.ts`; export it from there and import it). `saveTunnel` writes `JSON.stringify({ version: 1, tunnel }, null, 2) + "\n"`.

- [ ] **Step 4: Run the tests and see them pass**

Run: `node --test --test-timeout=30000 test/cli/config.test.ts` and `npm run check`
Expected: all pass; no type errors.

- [ ] **Step 5: Commit**

```bash
git add src/cli/config.ts src/cli/args.ts test/cli/config.test.ts
git commit -m "feat: read and write the saved tunnel in ~/.snowgate/config.json"
```

### Task 2: The flag and the choice

**Files:**
- Modify: `src/cli/args.ts` (the `run` case, `USAGE`, option list)
- Modify: `src/cli/config.ts` (add `chooseTunnel`)
- Test: `test/cli/args.test.ts`, `test/cli/config.test.ts`

**Interfaces:**
- Consumes: `SavedTunnel` from Task 1.
- Produces:
  - In `args.ts`: the run case becomes `{ kind: "run"; folder: string; tunnel: TunnelChoice | "saved" }`. No tunnel flag → `"saved"`; `--random-url` → `{ kind: "ngrok" }`; `--domain`/`--cloudflare` as today.
  - In `config.ts`: `export type TunnelPick = { choice: TunnelChoice; from: "flag" | "saved" | "default"; save: SavedTunnel | undefined }` and `export function chooseTunnel(flag: TunnelChoice | "saved", saved: SavedTunnel | undefined): TunnelPick`.
  - `export function savedTunnelLine(saved: SavedTunnel): string` in `config.ts`, returning the exact Global Constraints line.

- [ ] **Step 1: Write the failing tests**
  - `test/cli/args.test.ts`: change the `USAGE` constant to `"Usage: snowgate <folder> [--domain <name>.ngrok-free.app | --cloudflare <hostname> | --random-url]"`. Change `"a folder alone uses ngrok"` to `"a folder alone uses the saved tunnel"` expecting `tunnel: "saved"`. Add `"--random-url asks for a random ngrok URL"` expecting `tunnel: { kind: "ngrok" }`. Add `"--random-url with --domain or --cloudflare → error with the usage line"` (both combinations throw, message includes `USAGE`).
  - `test/cli/config.test.ts`, `chooseTunnel`:
    - flag `{ kind: "ngrok", domain: "b.ngrok-free.app" }`, saved ngrok `a` → `{ choice: flag, from: "flag", save: { kind: "ngrok", domain: "b.ngrok-free.app" } }`.
    - flag `{ kind: "cloudflare", hostname: "g.example.com" }`, saved undefined → `from: "flag"`, `save: { kind: "cloudflare", hostname: "g.example.com" }`.
    - flag `{ kind: "ngrok" }` (random), saved ngrok `a` → `{ choice: { kind: "ngrok" }, from: "flag", save: undefined }`.
    - `"saved"`, saved ngrok `a` → `{ choice: { kind: "ngrok", domain: "a..." }, from: "saved", save: undefined }`.
    - `"saved"`, saved undefined → `{ choice: { kind: "ngrok" }, from: "default", save: undefined }`.
  - `savedTunnelLine`: ngrok → exactly `Using the saved domain a.ngrok-free.app. To use another one, pass --domain, --cloudflare or --random-url.`; cloudflare → exactly `Using the saved Cloudflare hostname g.example.com. To use another one, pass --domain, --cloudflare or --random-url.`

- [ ] **Step 2: Run and see them fail**

Run: `node --test --test-timeout=30000 test/cli/args.test.ts test/cli/config.test.ts`
Expected: FAIL on the new and changed cases.

- [ ] **Step 3: Implement** the `args.ts` changes (add `"random-url": { type: "boolean" }`; conflict message `Use only one of --domain, --cloudflare and --random-url.`; add a `--random-url` line to `USAGE`: `Uses a new random ngrok URL for this run. The saved domain stays.`; change the `--domain` line to say it is saved for the next runs) and `chooseTunnel`, `savedTunnelLine` in `config.ts`.

- [ ] **Step 4: Run and see them pass**

Run: `node --test --test-timeout=30000 test/cli/args.test.ts test/cli/config.test.ts` and `npm run check`
Expected: all pass. `npm run check` fails in `main.ts` (it still reads `args.tunnel` as a `TunnelChoice`); that is fixed in Task 3, so commit Tasks 2 and 3 together if the reviewer requires a green type check per commit.

- [ ] **Step 5: Commit**

```bash
git add src/cli/args.ts src/cli/config.ts test/cli/args.test.ts test/cli/config.test.ts
git commit -m "feat: choose the tunnel from a flag, the saved setting, or a random URL"
```

### Task 3: Wire it into the command, and document it

**Files:**
- Modify: `src/cli/main.ts` (the run path and the `setup-cloudflare` branch)
- Modify: `README.md` ("Start Snowgate", "Use your own domain on Cloudflare", "If you have a problem")
- Test: `test/cli/main.test.ts`

**Interfaces:**
- Consumes: `CONFIG_PATH`, `loadSavedTunnel`, `saveTunnel`, `chooseTunnel`, `savedTunnelLine` (Tasks 1 and 2).

- [ ] **Step 1: Write the failing tests** in `test/cli/main.test.ts` (Unix-only, like the others: reuse `UNIX_ONLY`). Give `runCli` an optional `extraArgs: string[]` and an optional `home` so two runs can share one home folder. Add a fake-ngrok mode only if needed; mode `stays` with a `whileRunning` that sends `SIGINT` is enough.
  - `"a run with --domain saves it, and the next run without a flag uses it"`: run 1 with `["--domain", "saved.ngrok-free.app"]` until `is running`, then SIGINT; `assert.deepEqual(JSON.parse(read(home/.snowgate/config.json)), { version: 1, tunnel: { kind: "ngrok", domain: "saved.ngrok-free.app" } })`. Run 2 with no flag, same home: `assert.match(output, /Using the saved domain saved\.ngrok-free\.app/)`, and the line comes before `Starting.`
  - `"a run that fails does not save"`: mode `refuses` with `["--domain", "bad.ngrok-free.app"]` → exit 1 and `config.json` does not exist.
  - `"a bad config.json stops the start with a fix"`: write `"{"` to `home/.snowgate/config.json`; run → exit 1, output matches `/not valid JSON/` and `/delete it/`.

- [ ] **Step 2: Run and see them fail** (on macOS or Linux; on Windows they are skipped, so check with Step 6 instead)

Run: `node --test --test-timeout=30000 test/cli/main.test.ts`
Expected: FAIL on the new tests.

- [ ] **Step 3: Implement in `main.ts`**
  - Before preflight: `loadSavedTunnel(CONFIG_PATH)` in a try; on error print `Snowgate cannot start yet:\n\n✗ <message>\n` (the same format as the memory-file error) and return 1. Then `const pick = chooseTunnel(args.tunnel, saved)`; if `pick.from === "saved"`, print `savedTunnelLine(saved)`. Use `pick.choice` everywhere `args.tunnel` was used (preflight, `startTunnel`, `tunnelName`, `printRunning`'s stable-URL check).
  - After the server listens and `failIfChildDied()` passes, before `printRunning`: if `pick.save`, call `saveTunnel(CONFIG_PATH, pick.save)` in a try; on error print `Snowgate could not save the tunnel for the next start (<message>). It keeps running.` and continue.
  - In the `setup-cloudflare` branch: `const code = await runSetup(args.hostname)`; if `code === 0`, save `{ kind: "cloudflare", hostname: args.hostname }` the same way (warning on error) and print `The next start uses this hostname, so you can start Snowgate with: snowgate <folder>`; return `code`.

- [ ] **Step 4: Update `README.md`**: in "Start Snowgate", say that Snowgate remembers the domain after the first start, so later starts need only `snowgate <folder>`, and that `--random-url` uses a new URL one time; in the Cloudflare section step 6, the `--cloudflare` flag is now optional after the setup; in "Stop and remove access", add that deleting `~/.snowgate/config.json` forgets the saved tunnel; in "If you have a problem", add a row for `The settings file … is not valid JSON` → correct the file, or delete it and start once with `--domain` or `--cloudflare`.

- [ ] **Step 5: Run the checks**

Run: `npm run check`, then the full suite (`npm test`; on Windows with `C:\Windows\System32` first on PATH).
Expected: no type errors; every test passes (main tests skipped on Windows).

- [ ] **Step 6: Manual check on Windows** (the main tests skip there)
  1. Move the real `%USERPROFILE%\.snowgate\config.json` aside if it exists.
  2. `node dist/cli/main.js <scratch folder> --domain <the person's domain>` after `npm run build` → `Snowgate is running.`, Ctrl+C, and `config.json` holds the domain.
  3. `node dist/cli/main.js <scratch folder>` → the `Using the saved domain` line, then the same URL.
  4. `--random-url` → a random URL; afterwards `config.json` is unchanged.
  5. Write `{` into `config.json` → the start stops with the fix line. Restore the file.

- [ ] **Step 7: Commit**

```bash
git add src/cli/main.ts README.md test/cli/main.test.ts
git commit -m "feat: remember the last tunnel so a start needs only the folder"
```
