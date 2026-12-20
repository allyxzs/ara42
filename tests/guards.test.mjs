import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";

const source = readFileSync(new URL("../src/server.js", import.meta.url), "utf8");

// Extract pure functions without importing the server (which needs deps).
function extract(name) {
  const start = source.indexOf(`function ${name}(`);
  assert.ok(start >= 0, name);
  let depth = 0;
  for (let i = source.indexOf("{", start); i < source.length; i++) {
    if (source[i] === "{") depth++;
    if (source[i] === "}" && --depth === 0) {
      return eval(`(${source.slice(start, i + 1)})`);
    }
  }
  throw new Error(`unterminated ${name}`);
}

const normalizeEntryName = extract("normalizeEntryName");
const safeError = extract("safeError");

test("zip slip and absolute paths are rejected", () => {
  for (const bad of ["../evil.js", "a/../../evil.js", "/etc/passwd", "C:\\evil.js", "a\\b.js", "", ".."]) {
    assert.throws(() => normalizeEntryName(bad), undefined, bad);
  }
  assert.equal(normalizeEntryName("src/index.js"), "src/index.js");
  assert.equal(normalizeEntryName("./src//index.js"), "src/index.js");
});

test("safeError never echoes the token", () => {
  const token = "ghp_segredo-que-nao-pode-vazar";
  const msg = safeError(new Error(`falha usando ${token} aqui`), token);
  assert.ok(!msg.includes(token));
  assert.match(msg, /\[token ocultado\]/);
  assert.match(safeError(new Error("Bad credentials")), /Token inválido/);
  assert.match(safeError(new Error("API rate limit exceeded")), /Limite da API/);
  assert.ok(safeError(new Error("x".repeat(1000))).length <= 300);
});

test("extraction guards: symlink, caps, CRC, skip .env", () => {
  assert.match(source, /0o120000/); // symlink mode rejected
  assert.match(source, /count > cfg\.files/);
  assert.match(source, /entry\.uncompressedSize > cfg\.file/);
  assert.match(source, /expanded > cfg\.extracted/);
  assert.match(source, /crc >>> 0\) !== \(entry\.crc32 >>> 0\)/);
  assert.match(source, /skipEnv && path\.posix\.basename\(relative\)\.toLowerCase\(\) === '\.env'/);
  assert.match(source, /mode: 0o700/);
  assert.match(source, /mode: 0o600/);
});

test("token is cleared after the job and never in public job", () => {
  assert.match(source, /body\.token = null/);
  const publicJob = source.slice(source.indexOf("function publicJob"), source.indexOf("function emit"));
  assert.ok(!publicJob.includes("token"));
});

test("upload and publish limits are enforced", () => {
  assert.match(source, /rateLimit\(\{ windowMs: 60_000, limit: 12/);
  assert.match(source, /fileSize: cfg\.upload, files: 1/);
  assert.match(source, /body\.token\.length > 500/);
  assert.match(source, /helmet\(/);
  assert.match(source, /app\.disable\('x-powered-by'\)/);
});
