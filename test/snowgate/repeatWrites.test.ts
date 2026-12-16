import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createMcpHandler } from "../../src/snowgate/server.ts";
import { REPEAT_LIMIT, REPEAT_WINDOW_MS, RepeatWrites } from "../../src/snowgate/repeatWrites.ts";
import { makeDeps } from "../helpers/deps.ts";
import { startTestApp } from "../helpers/testApp.ts";
import { connectMcp, textOf, type ToolResult } from "../helpers/mcpClient.ts";

test("RepeatWrites counts each file's writes within the window", () => {
  let clock = 0;
  const writes = new RepeatWrites(() => clock);
  assert.equal(writes.record("/f/a.txt"), 1);
  assert.equal(writes.record("/f/a.txt"), 2);
  assert.equal(writes.record("/f/b.txt"), 1);
  clock += REPEAT_WINDOW_MS + 1;
  assert.equal(writes.record("/f/a.txt"), 1, "older writes leave the window");
});

test("through MCP: the 5th write of one file in 10 minutes still writes, with a note and a terminal line (issue #12)", async () => {
  const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "sgw-repeat-")));
  let clock = 1_000_000;
  const t = makeDeps(folder, { now: () => clock });
  const app = await startTestApp({ mcpHandler: createMcpHandler({ deps: t.deps }) });
  const { client } = await connectMcp(app);
  const write = (p: string, content: string) => client.callTool({ name: "write_file", arguments: { path: p, content } }) as Promise<ToolResult>;
  try {
    for (let i = 1; i < REPEAT_LIMIT; i++) {
      clock += 60_000;
      assert.doesNotMatch(textOf(await write("build/part7.txt", `try ${i}`)), /Note from Snowgate/);
    }
    clock += 60_000;
    const fifth = textOf(await write("build/part7.txt", "try 5"));
    assert.match(fifth, /^Wrote 1 line to build\/part7\.txt\./);
    assert.match(fifth, /Note from Snowgate: you have written build\/part7\.txt 5 times in the last 10 minutes\. If you are stuck, stop and tell the user what the problem is\./);
    assert.equal(fs.readFileSync(path.join(folder, "build", "part7.txt"), "utf8"), "try 5");
    assert.ok(t.lines.some((l) => l.includes("build/part7.txt written 5 times in 10 minutes")), t.lines.join("\n"));

    // Another file has its own count.
    assert.doesNotMatch(textOf(await write("build/other.txt", "x")), /Note from Snowgate/);
    // After a quiet stretch the count starts again.
    clock += REPEAT_WINDOW_MS + 1;
    assert.doesNotMatch(textOf(await write("build/part7.txt", "later")), /Note from Snowgate/);
  } finally {
    await client.close();
    await app.close();
  }
});

test("write_file's description says it is for text, and names what to do with a binary file", async () => {
  const folder = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), "sgw-repeat-")));
  const app = await startTestApp({ mcpHandler: createMcpHandler({ deps: makeDeps(folder).deps }) });
  const { client } = await connectMcp(app);
  try {
    const tool = (await client.listTools()).tools.find((x) => x.name === "write_file")!;
    assert.match(tool.description ?? "", /text only/i);
    assert.match(tool.description ?? "", /base64/);
    assert.match(tool.description ?? "", /script|download/);
  } finally {
    await client.close();
    await app.close();
  }
});
