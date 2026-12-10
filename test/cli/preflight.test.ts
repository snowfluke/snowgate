import { test } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { checkCloudflare, checkFolder, checkNgrokAuthtoken, checkNode, checkPort } from "../../src/cli/preflight.ts";
import { ngrokInstallFix } from "../../src/tunnel/ngrok.ts";
import { cloudflaredInstallFix } from "../../src/tunnel/cloudflare.ts";

test("Node under 22 is a problem with a download link; 22 and later are fine", () => {
  assert.ok(checkNode("v18.19.0")?.fix.includes("https://nodejs.org"));
  assert.ok(checkNode("v20.19.0")?.fix.includes("Node.js 22"));
  assert.equal(checkNode("v22.0.0"), undefined);
  assert.equal(checkNode("v25.2.1"), undefined);
});

test("no authtoken in the env or the ngrok config is a problem with the exact command", () => {
  const problem = checkNgrokAuthtoken({ env: undefined, configText: "version: \"3\"\n" });
  assert.equal(
    problem?.fix,
    "Run: ngrok config add-authtoken <your token from https://dashboard.ngrok.com/get-started/your-authtoken>",
  );
  assert.ok(checkNgrokAuthtoken({ env: undefined, configText: undefined }));
});

test("an authtoken in the config or the env is fine", () => {
  assert.equal(checkNgrokAuthtoken({ env: undefined, configText: "version: \"3\"\nagent:\n    authtoken: 2abc\n" }), undefined);
  assert.equal(checkNgrokAuthtoken({ env: "2abc", configText: undefined }), undefined);
});

test("a folder that does not exist is a problem that names the path", async () => {
  const missing = path.join(os.tmpdir(), "sgg-does-not-exist-123");
  const problem = await checkFolder(missing);
  assert.ok(problem?.what.includes(missing));
  assert.equal(await checkFolder(os.tmpdir()), undefined);
});

test("a file instead of a folder is a problem", async () => {
  assert.ok(await checkFolder(fileURLToPath(import.meta.url)));
});

test("a busy port is a problem with the plain-words fix", async () => {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as net.AddressInfo;
  try {
    const problem = await checkPort(port);
    assert.equal(problem?.what, `Port ${port} is in use.`);
    assert.equal(problem?.fix, "Stop the other program that uses it, then start again.");
  } finally {
    server.close();
  }
});

test("Cloudflare without cloudflared or without the tunnel is a problem with the exact fix", () => {
  assert.equal(checkCloudflare({ installed: false, tunnelExists: false }, "gemini.awala.my.id")?.fix, cloudflaredInstallFix());
  assert.equal(
    checkCloudflare({ installed: true, tunnelExists: false }, "gemini.awala.my.id")?.fix,
    "Run: snowgate setup-cloudflare gemini.awala.my.id",
  );
  assert.equal(checkCloudflare({ installed: true, tunnelExists: true }, "gemini.awala.my.id"), undefined);
});

test("install hints name the right tool for each system", () => {
  assert.equal(cloudflaredInstallFix("darwin"), "Run: brew install cloudflared");
  assert.equal(cloudflaredInstallFix("win32"), "Run: winget install --id Cloudflare.cloudflared");
  assert.match(cloudflaredInstallFix("linux"), /developers\.cloudflare\.com/);
  assert.equal(ngrokInstallFix("darwin"), "Run: brew install ngrok");
  assert.equal(ngrokInstallFix("win32"), "Run: winget install ngrok.ngrok");
  assert.match(ngrokInstallFix("linux"), /ngrok\.com\/download/);
});
