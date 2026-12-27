// Tests of scripts/fetch_bitsy.cmake against a local server, so they need no
// network. Run: node --test tests/parity/fetch_bitsy.test.mjs
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "scripts", "fetch_bitsy.cmake");
const body = "the file\n";
const hash = crypto.createHash("sha256").update(body).digest("hex");

/** Runs the script for one file; `answer(n)` is the status and body of the n-th request. */
async function run(t, answer, existing) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "fetch-bitsy-"));
  if (existing !== undefined) fs.writeFileSync(path.join(dir, "file.js"), existing);
  let requests = 0;
  const server = http.createServer((_, res) => {
    const [status, text] = answer(++requests);
    res.writeHead(status).end(text);
  });
  await new Promise((done) => server.listen(0, "127.0.0.1", done));
  t.after(() => {
    server.close();
    fs.rmSync(dir, { recursive: true });
  });
  const child = spawn("cmake", [
    `-DBITSY_URL=http://127.0.0.1:${server.address().port}`,
    `-DBITSY_DIR=${dir}`,
    `-DBITSY_FILES=file.js;file.js;${hash}`,
    "-DBITSY_RETRY_DELAY=0",
    "-P", script,
  ], { env: { ...process.env, no_proxy: "127.0.0.1", NO_PROXY: "127.0.0.1" } });
  let output = "";
  child.stdout.on("data", (data) => (output += data));
  child.stderr.on("data", (data) => (output += data));
  const code = await new Promise((done) => child.on("close", done));
  const file = path.join(dir, "file.js");
  return { code, output, requests, file: fs.existsSync(file) ? fs.readFileSync(file, "utf8") : null };
}

test("downloads a missing file", async (t) => {
  const result = await run(t, () => [200, body]);
  assert.equal(result.code, 0, result.output);
  assert.equal(result.file, body);
  assert.equal(result.requests, 1);
});

test("downloads nothing when the file is there with the right hash", async (t) => {
  const result = await run(t, () => [500, ""], body);
  assert.equal(result.code, 0, result.output);
  assert.equal(result.requests, 0);
});

test("tries again after an HTTP error", async (t) => {
  const result = await run(t, (n) => (n < 3 ? [429, "slow down"] : [200, body]));
  assert.equal(result.code, 0, result.output);
  assert.equal(result.file, body);
  assert.equal(result.requests, 3);
});

test("gives up after four tries, names the HTTP status and leaves no file", async (t) => {
  const result = await run(t, () => [429, "blocked"]);
  assert.notEqual(result.code, 0);
  assert.equal(result.requests, 4);
  assert.match(result.output, /HTTP 429/);
  assert.equal(result.file, null);
});

test("refuses a file with the wrong hash and leaves no file", async (t) => {
  const result = await run(t, () => [200, "something else"]);
  assert.notEqual(result.code, 0);
  assert.match(result.output, /SHA-256/);
  assert.equal(result.file, null);
});
