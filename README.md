# supergateway-gemini

supergateway-gemini lets the Gemini web app read and edit the files in one folder on your computer. It uses [supergateway](https://github.com/supercorp-ai/supergateway) to run the official MCP filesystem server, and [ngrok](https://ngrok.com) to give it a public HTTPS address. Gemini gets access only after you type a code that your terminal shows.

## What you need

- A Mac, a Linux computer, or a Windows 10 or 11 computer.
- Node.js 20 or later.
- A free ngrok account, or your own domain on Cloudflare. See [Use your own domain on Cloudflare](#use-your-own-domain-on-cloudflare).
- A personal Google account that can use custom apps in Gemini. Google requires that you are 18 or older, are in the US, have History turned on, and use Gemini in English. Work and school accounts cannot use custom apps. See [Connect & manage custom apps for Gemini Apps](https://support.google.com/gemini/answer/17209137).

## Install the tools

Do these steps one time.

1. Install Node.js 20 or later from https://nodejs.org. On Windows, you can run `winget install OpenJS.NodeJS.LTS` in PowerShell.
2. Install ngrok from https://ngrok.com/download. On Windows, you can run `winget install ngrok.ngrok`.
3. Create a free ngrok account at https://dashboard.ngrok.com/signup.
4. Copy your ngrok authtoken from https://dashboard.ngrok.com/get-started/your-authtoken.
5. Open a terminal and run this command with your authtoken:

   ```sh
   ngrok config add-authtoken <your-authtoken>
   ```

6. Get your free static domain at https://dashboard.ngrok.com/domains. Copy the domain name, for example `example-name.ngrok-free.app`.
7. Download this project and install it:

   ```sh
   git clone https://github.com/snowfluke/supergateway-gemini.git
   cd supergateway-gemini
   npm install
   ```

> **Note:** The static domain keeps your Gemini address the same after a restart. Without it, ngrok gives a new address each time, and you must add the app in Gemini again.

## Start supergateway-gemini

> **Note:** On Windows, the commands are the same in PowerShell, with backslashes in the path: `node dist\cli\main.js <folder> --domain <your-domain>`. A tool that you install with winget is available only in a new PowerShell window.

1. In the terminal, go to the `supergateway-gemini` folder.
2. Run this command with the folder that Gemini can use and your static domain:

   ```sh
   node dist/cli/main.js <folder> --domain <your-domain>
   ```

   Example: `node dist/cli/main.js ~/Documents/my-project --domain example-name.ngrok-free.app`

3. Make sure that the terminal shows `supergateway-gemini is running.`
4. If the terminal shows `supergateway-gemini cannot start yet`, do the step after each `Fix:` line. Then do step 2 again.
5. Keep the terminal open while you use Gemini.

> **Note:** Gemini loses access to the folder when you close the terminal or press Ctrl+C.

## Use your own domain on Cloudflare

Do this section only if your domain uses Cloudflare. Cloudflare then replaces ngrok, and your Gemini address is a hostname on your domain, for example `gemini.example.com`.

1. Install cloudflared. On a Mac, run `brew install cloudflared`. On Windows, run `winget install --id Cloudflare.cloudflared`. On Linux, use https://developers.cloudflare.com/cloudflare-one/connections/connect-networks/downloads/.
2. Select a hostname on your domain that has no DNS record, for example `gemini.example.com`.
3. In the `supergateway-gemini` folder, run this command one time:

   ```sh
   node dist/cli/main.js setup-cloudflare <hostname>
   ```

4. When the browser opens the Cloudflare page, select your domain and click **Authorize**.
5. Make sure that the terminal shows `The setup is complete.`
6. To start supergateway-gemini, use `--cloudflare` instead of `--domain`:

   ```sh
   node dist/cli/main.js <folder> --cloudflare <hostname>
   ```

> **Note:** The setup adds one DNS record for the hostname. If a record for that hostname exists, the setup stops and does not change it.

## Connect Gemini to the folder

Do these steps one time for each static domain.

1. Open https://gemini.google.com/devmode.
2. Click **Create new**.
3. In **MCP Server URL**, paste the URL that the terminal shows. The URL ends with `/mcp`.
4. Keep **Client ID** and **Client secret** empty.
5. Click **Next**.
6. If the browser shows the ngrok page "You are about to visit", click **Visit Site**.
7. Find the 8-digit approval code in the terminal.
8. On the page "Approve Gemini's access", type the approval code and click **Approve**.

> **Caution:** Type the approval code only on a page that opened right after you clicked **Next** in Gemini. If you type the code on a page from someone else's link, that person can get access to your folder.

## Use the folder in Gemini

1. Start a chat in Gemini.
2. Type `@` and select **Secure Filesystem Server**. This is the name that the app shows in Gemini.
3. Write your request after the app name. Example: `list the files in the allowed folder, then read notes.txt`.
4. When Gemini shows "Let Gemini use …?", read the tool name. Then click **Allow once**, **Always allow**, or **Don't allow**.

> **Caution:** If you click **Always allow** for a tool that changes files, Gemini uses that tool again without asking you.

> **Note:** If you do not select the app with `@`, Gemini can use a different app, for example Google Drive.

## What Gemini can do

Gemini can list, read, search, create, write, edit, and move files and folders in the folder that you gave. Gemini cannot see files outside that folder. A link inside the folder that points outside it does not give access. Gemini cannot run commands or programs on your computer.

## Stop and remove access

1. To stop, press Ctrl+C in the terminal.
2. To remove all approvals, delete the file `~/.supergateway-gemini/state.json`. On Windows, the file is `%USERPROFILE%\.supergateway-gemini\state.json`. You can do this while supergateway-gemini runs. After that, you must connect Gemini again.
3. To remove the app from Gemini, delete it in Gemini Developer Mode.

## If you have a problem

| Message or behavior | What to do |
|---|---|
| `Port 8000 is in use.` | Stop the other program that uses port 8000, or close the other supergateway-gemini terminal. Then start again. |
| `ngrok has no authtoken` | Do step 5 of [Install the tools](#install-the-tools). |
| `ERR_NGROK_108` | Your free ngrok account allows one ngrok session at a time. Stop the other ngrok program, then start again. |
| `Someone typed a wrong approval code` | If you did not type a wrong code, someone else has your URL. Press Ctrl+C to stop. |
| `A DNS record for … already exists` | Select a different hostname, or delete that record in the Cloudflare dashboard. Then do the setup again. |
| `Approvals are locked after 20 wrong codes` | Press Ctrl+C, then start supergateway-gemini again. |
| Gemini uses Google Drive or another app | Select **Secure Filesystem Server** with `@` in the chat. |

## Status

Tested on 2026-12-09 on macOS with Gemini Developer Mode. Gemini registered itself, the approval code worked, and Gemini listed, read, and edited a file in the folder. Gemini asked for permission before it used `append_file`. The same test passed through Cloudflare Tunnel on a custom hostname. After a restart on the same hostname, Gemini continued to work without a new approval.

After a restart or a session timeout, Gemini first sends some requests without its token, and the terminal shows `401 (Missing Authorization header)`. Gemini then starts a new session with its token after a few seconds. You do not have to do anything. Gemini opens a new MCP session for each chat turn and does not close it. supergateway-gemini ends a session after 5 minutes without use.

## For developers

```
Gemini ──https──> ngrok ──> supergateway-gemini 127.0.0.1:8000 ──> supergateway 127.0.0.1:<free port> ──> server-filesystem <folder>
                            (OAuth + /mcp proxy)                     (stateful, internal key)              (--confine-roots)
```

- Design: [docs/superpowers/specs/2026-12-09-supergateway-gemini-design.md](docs/superpowers/specs/2026-12-09-supergateway-gemini-design.md)
- Tests: `npm test`. Type check: `npm run check`. Build: `npm run build`.
- Source folders:
  - `src/oauth`: approval, tokens, and the state file
  - `src/proxy`: `/mcp` forwarding
  - `src/gateway`: the supergateway process
  - `src/tunnel`: the ngrok and cloudflared processes
  - `src/cli`: the command and the start-up checks
