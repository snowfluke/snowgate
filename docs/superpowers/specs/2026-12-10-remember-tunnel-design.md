# Remember the tunnel

Date: 2026-12-10
Status: approved 2026-12-10
Author: Fahrudin

## Intent

A person who uses Snowgate on more than one project types the same `--domain` (or `--cloudflare`) every time and only the folder changes. Snowgate should remember the last tunnel that started, so `snowgate <folder>` is enough after the first run. The address must stay the same, because Gemini's approvals are kept per public address (the issuer in `state.json`).

## Goals

- After one successful start with `--domain` or `--cloudflare`, `snowgate <folder>` uses the same tunnel.
- `snowgate setup-cloudflare <hostname>` also saves the hostname, so the README's next step needs no flag.
- The terminal always says which tunnel it uses and that it came from the saved setting.
- A flag on the command line always wins over the saved setting, and replaces it after a successful start.

## Non-goals

- Named profiles or saved folders (`snowgate tilik`). The folder stays a required argument.
- An environment variable or a `set-domain` command.
- Moving the folder or other options into the saved setting.

## Anti-goals

- A wrong domain that is saved: a domain that ngrok refuses (for example `ERR_NGROK_320`) is not saved.
- A tunnel choice that the person cannot see before Gemini connects.

## Approaches

- **A. Remember the last tunnel that started (picked).** No new command to learn. It follows the "do it one time" pattern of `setup-cloudflare`. The cost is one new file and one flag to go back to a random ngrok URL.
- **B. `snowgate set-domain <name>`.** Nothing is saved without an explicit step, but it adds a command to learn and document for the same result as A.
- **C. `SNOWGATE_DOMAIN` environment variable.** Least code, but setting a user environment variable on Windows is a step that the README's readers find hard.

A was picked because it removes the repeated flag with no new step.

## Design

- **File:** `~/.snowgate/config.json` (`%USERPROFILE%\.snowgate\config.json` on Windows), written with `writePrivateFile`. Shape: `{ "version": 1, "tunnel": { "kind": "ngrok", "domain": "..." } }` or `{ "version": 1, "tunnel": { "kind": "cloudflare", "hostname": "..." } }`. A separate file from `state.json`, because `state.json` holds tokens and is validated strictly.
- **Order:** a flag (`--domain`, `--cloudflare`, `--random-url`) > the saved tunnel > a random ngrok URL.
- **New flag `--random-url`:** uses ngrok without a domain for this run and does not change the saved setting. It cannot be used with `--domain` or `--cloudflare`.
- **When to save:** after the tunnel reports its public URL, before `Snowgate is running.` is printed. A run that fails in preflight or in the tunnel saves nothing. A run without a flag does not write the file.
- **Terminal:** when the saved tunnel is used, print one line before `Starting.`: `Using the saved domain <domain>. To use another one, pass --domain, --cloudflare or --random-url.`
- **Bad file:** if `config.json` is not valid JSON or has an unknown shape, preflight reports it with a `Fix:` line (correct or delete the file), the same as the memory file.
- **setup-cloudflare:** after `The setup is complete.`, save `{ kind: "cloudflare", hostname }`.
- **Code:** `src/cli/config.ts` (read, validate, save), a pure `chooseTunnel(args, saved)` used by `main.ts`, and `args.ts` changes for `--random-url` and an optional tunnel. `USAGE` and the README sections "Start Snowgate" and "Use your own domain on Cloudflare" are updated.
- **Tests:** `test/cli/args.test.ts` (new flag, conflicts), `test/cli/config.test.ts` (round trip, bad JSON, unknown shape), and `chooseTunnel` cases (flag wins, saved used, random URL, nothing saved).

## Left to the builder

- The exact wording of the README lines and the preflight message, in the README's existing style.
- Whether `chooseTunnel` lives in `args.ts` or `config.ts`.

## Open

- Upstream acceptance. This is a proposal from a fork; the maintainer may prefer another shape.
