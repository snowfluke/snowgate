# Snowgate

![In the Gemini web app, Gemini fixes a failing test through Snowgate and asks before a git push. In Google AI Studio, the Snowgate extension asks before Gemini writes a new test file. Then a coding agent asks for three speech clips, and one click saves them all](docs/banner.gif)

[![Latest release](https://img.shields.io/github/v/release/snowfluke/snowgate)](https://github.com/snowfluke/snowgate/releases/latest) [![Tests](https://github.com/snowfluke/snowgate/actions/workflows/test.yml/badge.svg)](https://github.com/snowfluke/snowgate/actions/workflows/test.yml) [![License: MIT](https://img.shields.io/github/license/snowfluke/snowgate)](LICENSE) ![macOS, Linux, Windows](https://img.shields.io/badge/platform-macOS%20%7C%20Linux%20%7C%20Windows-informational)

Snowgate lets the Gemini web app work in one folder on your computer. Gemini can read, search, edit, and create files in the folder. Gemini can also run commands there, for example to build and test a project. Snowgate checks each command before it runs, and some commands run only after you approve them in Gemini.

Snowgate uses [ngrok](https://ngrok.com), or your own domain on Cloudflare, to give Gemini a public HTTPS address. Gemini gets access only after you approve it with a code that your terminal shows.

Snowgate also works in Google AI Studio, through the Snowgate browser extension for Brave or Chrome. There, Snowgate runs on your computer only and needs no tunnel. See [Use Snowgate in Google AI Studio](#use-snowgate-in-google-ai-studio).

> **Warning:** Snowgate is a safety net, not a sandbox. A script that Gemini writes and runs can do anything that you can do on your computer. Read what Gemini wants to run before you allow it.

## Install

macOS with Apple silicon, in Terminal (on an Intel Mac or on Linux, use `snowgate_darwin_amd64`, `snowgate_linux_amd64` or `snowgate_linux_arm64` in the file name):

```sh
curl -fsSLO https://github.com/snowfluke/snowgate/releases/latest/download/snowgate_darwin_arm64.tar.gz
tar -xzf snowgate_darwin_arm64.tar.gz
sudo install -m 0755 snowgate /usr/local/bin/snowgate
snowgate --version
```

Windows, in PowerShell (if you do not have Git for Windows, run `winget install Git.Git` first). Then open a new PowerShell window:

```powershell
Invoke-WebRequest https://github.com/snowfluke/snowgate/releases/latest/download/snowgate_windows_amd64.zip -OutFile snowgate.zip
Expand-Archive snowgate.zip -DestinationPath "$env:LOCALAPPDATA\Programs\snowgate"
[Environment]::SetEnvironmentVariable("Path", [Environment]::GetEnvironmentVariable("Path", "User") + ";$env:LOCALAPPDATA\Programs\snowgate", "User")
```

> **Note:** The program has no code signature. If macOS says that it cannot check the program, run `xattr -d com.apple.quarantine /usr/local/bin/snowgate`. If Windows shows "Windows protected your PC", click **More info**, then **Run anyway**.

## Quick start

1. [Set up ngrok](#set-up-ngrok) one time: install it, create a free account, and run `ngrok config add-authtoken <your-authtoken>`.
2. Start Snowgate with your project folder and your free ngrok domain:

   ```sh
   snowgate ~/Documents/my-project --domain example-name.ngrok-free.app
   ```

   Next time, `snowgate ~/Documents/my-project` is enough. Snowgate keeps the domain.
3. [Connect Gemini](#connect-gemini-to-snowgate): open https://gemini.google.com/devmode and click **Create new**. Paste the URL that the terminal shows, then type the 8-digit code from the terminal on the page that opens.
4. In a Gemini chat, type `@Snowgate run the tests and fix the first failure`.

To use Google AI Studio instead, start Snowgate with `snowgate ~/Documents/my-project --aistudio` and [install the extension](#use-snowgate-in-google-ai-studio). You do not need ngrok for this.

## What you need

- A Mac (Apple silicon or Intel), a Linux computer (x86-64 or Arm), or a Windows 10 or 11 computer (x86-64).
- On Windows, Git for Windows. Snowgate runs commands in its Git Bash.
- A free ngrok account, or your own domain on Cloudflare. See [Use your own domain on Cloudflare](#use-your-own-domain-on-cloudflare).
- A personal Google account that can use custom apps in Gemini. Google requires that you are 18 or older, are in the US, have History turned on, and use Gemini in English. Work and school accounts cannot use custom apps. See [Connect & manage custom apps for Gemini Apps](https://support.google.com/gemini/answer/17209137).

## Set up ngrok

Do these steps one time.

1. Install ngrok from https://ngrok.com/download. On Windows, you can run `winget install ngrok.ngrok`.
2. Create a free ngrok account at https://dashboard.ngrok.com/signup.
3. Copy your ngrok authtoken from https://dashboard.ngrok.com/get-started/your-authtoken.
4. Open a terminal and run this command with your authtoken:

   ```sh
   ngrok config add-authtoken <your-authtoken>
   ```

5. Get your free static domain at https://dashboard.ngrok.com/domains. Copy the domain name, for example `example-name.ngrok-free.app`.

> **Note:** The static domain keeps your Gemini address the same after a restart. Without it, ngrok gives a new address each time, and you must add the app in Gemini again.

## Start Snowgate

1. Open a terminal.
2. Run this command with the folder that Gemini can use and your static domain:

   ```sh
   snowgate <folder> --domain <your-domain>
   ```

   Example: `snowgate ~/Documents/my-project --domain example-name.ngrok-free.app`

3. Make sure that the terminal shows `Snowgate is running.`
4. If the terminal shows `Snowgate cannot start yet`, do the step after each `Fix:` line. Then do step 2 again.
5. Keep the terminal open while you use Gemini.

Snowgate saves the domain after the first start. To start again, or to use a different folder, type only the folder:

```sh
snowgate <folder>
```

The terminal then shows `Using the saved domain …`. To use a different domain, give `--domain` again. To use a new random ngrok URL one time, give `--random-url`. The saved domain stays.

> **Note:** Gemini's approval belongs to the address, not to the folder. When you start with a different folder and the same domain, you do not have to connect Gemini again.

> **Note:** Gemini loses access to the folder when you close the terminal or press Ctrl+C. Snowgate then also stops the commands and the background processes that Gemini started.

## Connect Gemini to Snowgate

Do these steps one time for each address.

1. Open https://gemini.google.com/devmode.
2. Click **Create new**.
3. In the name field, type `Snowgate`. Gemini shows this name in chats.
4. In **MCP Server URL**, paste the URL that the terminal shows. The URL ends with `/mcp`.
5. Keep **Client ID** and **Client secret** empty.
6. Click **Next**.
7. If the browser shows the ngrok page "You are about to visit", click **Visit Site**.
8. Find the 8-digit approval code in the terminal.
9. On the page "Approve Gemini's access", type the approval code and click **Approve**.

> **Caution:** Type the approval code only on a page that opened right after you clicked **Next** in Gemini. If you type the code on a page from someone else's link, that person can get access to your folder.

> **Note:** When you update Snowgate, Gemini gets the new tools in the next chat turn. You do not have to click **Sync schema**.

## Use Snowgate in Gemini

1. Start a chat in Gemini.
2. Type `@` and select **Snowgate**.
3. Write your request after the app name. Example: `@Snowgate run the tests and fix the first failure`.
4. When Gemini shows "Let Gemini use …?", read the tool name and the command. Then click **Allow once**, **Always allow**, or **Don't allow**.
5. If Gemini shows "Let Gemini use approve command …?", the command needs your OK. Read the command in the Snowgate terminal, after "Gemini wants to run:". If you agree, click **Allow once**.

> **Caution:** Do not use Gemini's message to decide on an approval card. A file or a web page can make Gemini describe a command incorrectly. The Snowgate terminal always shows the exact command.

Each new command first shows the card "Let Gemini use run command?", and a risky command then also shows an approval card. To see only the approval cards, click **Always allow** on the `run_command` card and on the `start_process` card one time.

> **Caution:** After you click **Always allow** for `run_command`, all commands that Snowgate puts in the "Allowed" group run without a card. This includes scripts, `npx`, `python -c`, and `node -e`, which Snowgate cannot read. Snowgate still blocks dangerous commands, and still shows an approval card before the commands in the "Needs your OK" group.

> **Note:** If you do not select Snowgate with `@`, Gemini can use a different app, for example Google Drive.

## Use Snowgate in Google AI Studio

Google AI Studio cannot connect to an MCP server. The Snowgate extension for Brave or Chrome gives Gemini's function calls in AI Studio to Snowgate. In this mode, Snowgate runs on your computer only and uses no tunnel.

Do these steps one time:

1. Download `snowgate_extension.zip` from the [latest release](https://github.com/snowfluke/snowgate/releases/latest) and unzip it.
2. In the browser, open `brave://extensions` or `chrome://extensions`.
3. Turn on **Developer mode**.
4. Click **Load unpacked** and select the unzipped folder.
5. In a terminal, run `snowgate <folder> --aistudio`.
6. Find the key in the terminal, after "Paste this key into the Snowgate extension".
7. Click the Snowgate icon in the browser toolbar. Paste the key in **Key** and click **Save**.

Snowgate keeps the key in `~/.snowgate/aistudio-key`, so the key stays the same after a restart.

Do these steps for each prompt:

1. Start Snowgate with `snowgate <folder> --aistudio`.
2. Open a new prompt in https://aistudio.google.com.
3. Click the Snowgate icon, then click **Load tools into this prompt**. This turns on **Function calling**, adds Snowgate's tools, and puts Snowgate's rules in **System instructions**. AI Studio does not allow **Grounding with Google Search** together with function calls, so the extension turns it off.
4. Turn on **Answer function calls**. While it is on, the Snowgate icon in the toolbar shows ON.
5. Write your request in AI Studio and click **Run**.

When Gemini calls a tool, the extension gets the result from Snowgate and sends it to Gemini. Each call then shows only its function name.

If a command needs your OK, the box of that call shows the command and the buttons **Allow** and **Deny**. Read the command. If you agree, click **Allow**. If you do not agree, click **Deny**, and Gemini gets a message that the command did not run.

> **Warning:** Do not click **Allow** for a command that you do not understand. An approved command runs with your tokens and keys.

While **Ask before changes** is on, a call that edits a file or runs a command shows the call in its box, with the buttons **Run … with Snowgate** and **Deny**. **Ask before changes** is on until you turn it off.

> **Caution:** If you turn off **Ask before changes**, Snowgate does not ask before it edits a file or runs a command from the "Allowed" group. Use AI Studio only on a folder that you can restore, for example a folder in Git.

> **Note:** The extension runs a call only after you click **Run** in that tab. A call in an old prompt, or in a tab that you reloaded, shows the button **Run … with Snowgate**.

> **Note:** Sometimes Gemini's turn in AI Studio ends empty, because Gemini wrote a function call that AI Studio could not read. To try again, click **Rerun** on that turn, or send your request again.

> **Note:** The extension reads AI Studio's page. If Google changes the page, the extension can stop working until a new release of Snowgate.

To stop, turn off **Answer function calls** in the extension, or press Ctrl+C in the terminal.

## Make speech files with Google AI Studio

`snowgate speak` makes WAV files from text with Gemini's speech model, through AI Studio's speech page. You do not need an API key.

First, install the extension with steps 1 to 4 of [Use Snowgate in Google AI Studio](#use-snowgate-in-google-ai-studio). Then do these steps:

1. In a terminal, go to your project folder and run `snowgate speak`.
2. Open https://aistudio.google.com/generate-speech and keep the tab visible. If the terminal shows a key, click the Snowgate icon, paste the key in **Key** and click **Save**.
3. Answer the questions in the terminal: the text, the voice, the style and the file name. Press Enter to accept a suggestion. For the voice, type `?` to see a list.
4. For the first clip after the page loads, click **Run** in AI Studio. For the next clips that you type, Snowgate clicks **Run** for you.

Snowgate saves the file when AI Studio has played the clip to the end, and asks for the next text. To make the same text again with another voice or style, press Enter at **Text**. To cancel a clip, press Ctrl+C, or click **Skip this clip** in AI Studio. To stop, press Ctrl+C at a question.

Each clip has one speaker and at most 5,000 characters. For sounds such as a laugh, put tags such as `<laugh>` in the text. In this mode, Gemini cannot read or change your files.

AI Studio plays each clip while it makes it. The extension mutes the tab for that time, so you hear nothing. To listen, open the saved file, or click Play on the page after the clip is saved.

### Make a dialog in one file

For a scene with many lines, write a script and make one file from it. AI Studio makes all lines in one request, so you click **Run** one time, and the lines sound like one conversation.

1. Write the script in a text file, with one line of speech on each line. The style is optional:

   ```text
   # Lines that start with # do not count.
   Puck [shy]: Oh.
   Puck: I did not see you there.
   Kore [warm and calm]: Hello! Come in. <laugh>
   ```

2. Run `snowgate speak --dialog scene.txt --out scene.wav`.

A dialog can have two voices, 50 lines and 5,000 characters. Snowgate saves one file and does not split it, because AI Studio does not tell where a line starts. If you need a file for each line, make a clip for each line.

### Let a coding agent make clips

Coding agents such as pi and opencode can ask for clips too. There are two commands:

- `snowgate receiver` receives clips and saves them in the folder where you start it, or in another one with `snowgate receiver <folder>`. You keep it open.
- `snowgate speak "<text>"` makes one clip. The agent runs it.

1. In a terminal, go to the project folder, run `snowgate receiver` and keep it open.
2. Keep AI Studio's speech page open in a visible tab.
3. Tell the agent, for example in `AGENTS.md`:

   ```text
   To make a speech file, run: snowgate speak "<text>" --out <file>.wav --voice Kore --style "warm and calm"
   Run snowgate speak --help first. I must click Run in AI Studio for each clip, so allow several minutes.
   For a scene with at most two voices, prefer one file: snowgate speak --dialog <script>.txt --out <file>.wav
   ```

4. When the agent asks for a clip, click **Run** in AI Studio.

Clips wait in a queue. When more than one clip waits, the Snowgate panel shows **Run all … waiting clips**: one click runs the clips that wait at that moment, one after another. A clip that the agent asks for later needs a new click, so an agent cannot use up your quota alone. If the time limit of the agent stops its command, the clip stays in the receiver, and Snowgate still saves it after you click **Run**.

Without a receiver, `snowgate speak` is the receiver itself until its clip is saved. If the command then ends early, the clip is lost.

> **Note:** Google can use what you write in AI Studio without a paid plan to improve its products, and people at Google can read it. Do not use confidential text. See the [Gemini API terms](https://ai.google.dev/gemini-api/terms).

> **Note:** On a slow network, parts of AI Studio's page can stay missing. The Snowgate panel then says what is missing, and your clip stays in the queue. Click **Reload the page**.

> **Note:** After some time, AI Studio can refuse clips with "permission denied". In the Snowgate panel, click **Reload the page**. Snowgate then fills in the clip again, and you click **Run**. To end the command instead, click **Skip this clip**.

> **Note:** For many clips, or clips without a click, use the [Gemini API](https://ai.google.dev/gemini-api/docs/speech-generation) instead. It has the same speech model.

## Use your own domain on Cloudflare

Do this section only if your domain uses Cloudflare. Cloudflare then replaces ngrok, and your Gemini address is a hostname on your domain, for example `gemini.example.com`.

1. Install cloudflared. On a Mac, run `brew install cloudflared`. On Windows, run `winget install --id Cloudflare.cloudflared`. On Linux, use https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/.
2. Select a hostname on your domain that has no DNS record, for example `gemini.example.com`.
3. Run this command one time:

   ```sh
   snowgate setup-cloudflare <hostname>
   ```

4. When the browser opens the Cloudflare page, select your domain and click **Authorize**.
5. Make sure that the terminal shows `The setup is complete.`
6. To start Snowgate, type only the folder. The setup saved the hostname:

   ```sh
   snowgate <folder>
   ```

   If you used ngrok before, the setup replaces the saved ngrok domain. To use ngrok again, start one time with `--domain`.

> **Note:** The setup adds one DNS record for the hostname. If a record for that hostname exists, the setup stops and does not change it.

## Use Snowgate for more than one project

You can start one Snowgate for each project. Each Snowgate then has its own folder, notes and Gemini connection. Each Snowgate needs a different port and a different address.

1. Start the first Snowgate as usual. It uses port 8000.
2. Open a second terminal.
3. Start the second Snowgate with the folder of the second project and a different port:

   ```sh
   snowgate <folder> --port 8002 --domain <your-domain>
   ```

4. [Connect Gemini](#connect-gemini-to-snowgate) with the URL that the second terminal shows. Use the Google account for the second project.

A Snowgate with `--port` uses ngrok. It does not use or change the saved domain or hostname. Without `--domain`, it uses a new random ngrok URL.

> **Note:** A free ngrok account allows one ngrok connection at a time. With a free account, start the first Snowgate with Cloudflare and the second Snowgate with ngrok.

> **Note:** Only the Snowgate on port 8000 can use Cloudflare, because all Snowgates use the same Cloudflare tunnel. Port 8001 is for AI Studio.

## What Gemini can do

Gemini can use these tools. A read-only tool shows no "Let Gemini use …?" card.

| Tool | What it does | Card |
|---|---|---|
| `read_file` | Reads a file with line numbers, or shows an image. | No |
| `list_directory` | Lists the files and folders. | No |
| `project_map` | Lists every file with its size and the names it exports. | No |
| `glob` | Finds files by name pattern, for example `src/**/*.ts`. | No |
| `grep` | Finds text in files. | No |
| `write_file` | Creates a text file or replaces all of its content. After 5 writes of the same file in 10 minutes, it tells Gemini to stop if it is stuck. | Yes |
| `edit_file` | Replaces exact text in a file. | Yes |
| `run_command` | Runs a command in Bash, for at most 45 seconds. | Yes |
| `run_readonly_command` | Runs a command that only reads, for example `git status`. | No |
| `approve_command_…` | Runs a command that needs your OK, after you allow it. | Yes, every time |
| `start_process` | Starts a server or a long job that continues to run. | Yes |
| `read_process_output` | Shows the output of a started process. | No |
| `stop_process` | Stops a started process. | Yes |
| `list_processes` | Lists the started processes. | No |
| `get_context` | Shows the project notes, the task list, and the git status. | No |
| `remember` | Saves a note for later chats. | No |
| `forget` | Deletes a saved note. | Yes |
| `update_tasks` | Keeps a task list for work with many steps. | No |

When Gemini reads a lot of text in one message, Snowgate tells it to answer and continue in the next message, so the answer does not get lost. For a large task, such as a review of the whole project, ask for one part per message.

Gemini cannot see files outside the folder. A link inside the folder that points outside it does not give access. Each command starts in the folder.

## How Snowgate checks commands

Snowgate puts each command into one of four groups before it runs:

| Group | Examples | What happens |
|---|---|---|
| Read-only | `ls`, `cat`, `git status`, `rg` | The command runs with no card. |
| Allowed | `npm test`, `git commit`, `rm -rf dist` | The command runs after you allow the Gemini card. |
| Needs your OK | `git push`, `curl`, a path outside the folder, `npm publish` | The command runs only after you allow it in Gemini's approval card. |
| Blocked | `sudo`, `git push --force`, `rm -rf ~`, files in `~/.ssh` | The command does not run. |

For a command that needs your OK, Gemini calls a tool named `approve_command_…`, and Gemini asks you in a card. The terminal shows the full command and the reason. An approval is for one command only, and it expires after 5 minutes. The approval tool gets a new name after each use, so **Always allow** on one approval does not cover the next command.

Commands do not get environment variables that contain tokens, keys, or passwords. A command that you approve in the card gets all of your environment variables.

> **Warning:** Do not allow an approval card for a command that you do not understand. An approved command runs with your tokens and keys.

Snowgate cannot see what a script, `npx`, `python -c`, or `node -e` does. The `run_command` card is then the only check. After you click **Always allow** for `run_command`, there is no check for these commands.

## Code graph with Gortex

If [Gortex](https://gortex.dev) is installed, Snowgate uses it to answer questions about the code without reading files, for example which functions call `classify`. Gemini then gets eight more read-only tools, such as `gortex_search_symbols`, `gortex_get_callers` and `gortex_get_symbol_source`.

1. Install Gortex. On a Mac or on Linux, run `brew install zzet/tap/gortex` or `curl -fsSL https://get.gortex.dev | sh`.
2. Start Snowgate as usual. The terminal shows `Gortex is ready` after Gortex has indexed the folder. The first time, this can take a few minutes for a large project.

Snowgate adds the folder to Gortex's list of repositories (`gortex track`), which Gortex keeps in `~/.gortex`. If Snowgate started the Gortex daemon, the last Snowgate that stops also stops the daemon. Gortex answers only for the shared folder, and Snowgate passes on only the arguments that each tool lists. To remove the folder from Gortex, run `gortex untrack <folder> --confirm`.

## Memory

Gemini forgets everything between chats. Snowgate keeps notes and a task list for each project, so that a new chat can continue the work. Gemini gets these notes in each chat turn.

Snowgate keeps this memory outside the project, in `~/.snowgate/projects/`. On Windows, the folder is `%USERPROFILE%\.snowgate\projects\`. The terminal shows the full text of each note that Gemini saves or deletes.

If the project has an `AGENTS.md`, `GEMINI.md`, or `CLAUDE.md` file, Gemini also gets its first 4,000 characters.

To delete all notes for all projects, delete the folder `~/.snowgate/projects/`.

## Stop and remove access

1. To stop, press Ctrl+C in the terminal.
2. To remove all approvals, delete the file `~/.snowgate/state.json`. On Windows, the file is `%USERPROFILE%\.snowgate\state.json`. After that, you must connect Gemini again.
3. To remove the app from Gemini, delete it in Gemini Developer Mode.
4. To forget the saved domain or hostname, delete the file `~/.snowgate/config.json`. On Windows, the file is `%USERPROFILE%\.snowgate\config.json`.
5. To make a new key for the AI Studio extension, delete the file `~/.snowgate/aistudio-key`. Snowgate makes a new key at the next start with `--aistudio`.

## Update Snowgate

To get a newer version, run `snowgate update`. It downloads the newest release, checks it against the release's `SHA256SUMS`, and replaces the program.

To update the AI Studio extension, download the new `snowgate_extension.zip` and put its files in the folder that you loaded. Then open `brave://extensions` or `chrome://extensions` and click the reload icon on the Snowgate extension. If you do not click it, the browser can keep the old version. Each release also has a build-provenance attestation. To check an archive, run `gh attestation verify <archive> --repo snowfluke/snowgate`.

## If you have a problem

| Message or behavior | What to do |
|---|---|
| `Port 8000 is in use.` | Stop the other program that uses port 8000, or close the other Snowgate terminal. Then start again. To run two Snowgates, see [Use Snowgate for more than one project](#use-snowgate-for-more-than-one-project). |
| `ngrok has no authtoken` | Do step 4 of [Set up ngrok](#set-up-ngrok). |
| `ERR_NGROK_108` | Your free ngrok account allows one ngrok session at a time. Stop the other ngrok program, then start again. |
| `Git Bash is not installed` | Run `winget install Git.Git`, open a new PowerShell window, and start again. |
| `Someone typed a wrong approval code` | If you did not type a wrong code, someone else has your URL. Press Ctrl+C to stop. |
| `A DNS record for … already exists` | Select a different hostname, or delete that record in the Cloudflare dashboard. Then do the setup again. |
| `Approvals are locked after 20 wrong codes` | Press Ctrl+C, then start Snowgate again. |
| `The memory file … is not valid JSON` | Correct the file, or delete it. If you delete it, the notes for that project are lost. |
| `The settings file … is not valid JSON` or `… has an unknown format` | Correct the file, or delete it. Then start one time with `--domain` or `--cloudflare`. |
| Gemini says `DEADLINE_EXCEEDED` | Gemini waits about 60 seconds for a tool. Tell Gemini to use `start_process` for long jobs. |
| Gemini uses Google Drive or another app | Select **Snowgate** with `@` in the chat. |
| Gemini says `Account linking is required to use this custom app` | Connect again. If it fails again, add the app at https://gemini.google.com/apps with **Add a custom app**. When the connection works, the terminal shows `POST /mcp 200` after `POST /token 200`. |
| `A Gemini account cannot connect, because all 20 places for Gemini accounts are in use` | Snowgate keeps 20 places for Gemini accounts. A place becomes free after its account does not use Snowgate for 30 days. To get a place now, delete the state file (see [Stop and remove access](#stop-and-remove-access)), then connect each account again. |

## For developers

```
Gemini ──https──> ngrok or cloudflared ──> snowgate 127.0.0.1:8000
                                           OAuth, then /mcp: Snowgate's MCP server, in the same process
```

- Design: [docs/superpowers/specs/2026-12-10-snowgate-design.md](docs/superpowers/specs/2026-12-10-snowgate-design.md)
- Run from source with Node.js 22 or later: `npm install`, then `node dist/cli/main.js <folder>`.
- Tests: `npm test`. Type check: `npm run check`. Build: `npm run build`.
- The single programs: `bun scripts/build-binaries.ts` writes the archives and `SHA256SUMS` to `dist-bin/`. A `vX.Y.Z` tag runs `.github/workflows/release.yml`, which starts each program on its own system and drafts the release.
- Banner: `docs/banner/` (HyperFrames). `npx hyperframes render -o out.mp4` there, then ffmpeg to `docs/banner.gif` at 15 fps, 1200 px wide.
- Source folders:
  - `src/oauth`: approval, tokens, and the state file
  - `src/snowgate`: the MCP server, the tools, the command guard (`guard/`), and memory (`context/`)
  - `src/tunnel`: the ngrok and cloudflared processes
  - `src/cli`: the command and the start-up checks

## License

MIT. See [LICENSE](LICENSE).
