import { test } from "node:test";
import assert from "node:assert/strict";
import { MAX_PATCH_BYTES, MAX_PATCH_FILES, MAX_PATCH_LINES, fetchPatchUpload, parseGitPatch, patchUploadPath } from "./patch-data.ts";

const patch = `diff --git a/src/old.ts b/src/new.ts
similarity index 91%
rename from src/old.ts
rename to src/new.ts
index 1111111..2222222 100644
--- a/src/old.ts
+++ b/src/new.ts
@@ -1,2 +1,2 @@
-export const label = "old";
+export const label = "<script>alert('still text')</script>";
 keep();
diff --git a/docs/start.md b/docs/start.md
new file mode 100644
index 0000000..3333333
--- /dev/null
+++ b/docs/start.md
@@ -0,0 +1,2 @@
+# Start
+Use the app.
diff --git a/public/logo.bin b/public/logo.bin
index 1234567..7654321 100644
Binary files a/public/logo.bin and b/public/logo.bin differ
`;

test("parses multi-file git patches without treating metadata as source lines", () => {
  const parsed = parseGitPatch(patch);
  assert.equal(parsed.files.length, 3);
  assert.deepEqual(parsed.files.map((file) => [file.path, file.status, file.additions, file.deletions]), [
    ["src/new.ts", "renamed", 1, 1],
    ["docs/start.md", "added", 2, 0],
    ["public/logo.bin", "binary", 0, 0],
  ]);
  assert.equal(parsed.files[0].patch.startsWith("@@"), true);
  assert.equal(parsed.files[0].patch.includes("rename from"), false);
  assert.equal(parsed.files[2].detail, "Binary file changed.");
  assert.equal(parsed.additions, 3);
  assert.equal(parsed.deletions, 1);
});

test("describes deletes and metadata-only changes", () => {
  const parsed = parseGitPatch(`diff --git a/gone.txt b/gone.txt
deleted file mode 100644
--- a/gone.txt
+++ /dev/null
@@ -1 +0,0 @@
-gone
diff --git a/run.sh b/run.sh
old mode 100644
new mode 100755
`);
  assert.equal(parsed.files[0].status, "deleted");
  assert.equal(parsed.files[0].path, "gone.txt");
  assert.equal(parsed.files[1].status, "metadata");
  assert.match(parsed.files[1].detail, /metadata/);
});

test("reads spaced and git-quoted paths and stops at the hunk boundary", () => {
  const spaced = parseGitPatch(`diff --git a/file with space.txt b/file with space.txt
old mode 100644
new mode 100755
`);
  assert.equal(spaced.files[0].path, "file with space.txt");
  const quoted = parseGitPatch(String.raw`diff --git "a/\303\251.txt" "b/\303\251.txt"
--- "a/\303\251.txt"
+++ "b/\303\251.txt"
@@ -1 +1 @@
-value
+++literal
-- 
2.42.0
`);
  assert.equal(quoted.files[0].path, "é.txt");
  assert.equal(quoted.files[0].additions, 1);
  assert.equal(quoted.files[0].patch.includes("2.42.0"), false);
  const rename = parseGitPatch(String.raw`diff --git "a/old name.txt" "b/\303\251 new.txt"
similarity index 100%
rename from "old name.txt"
rename to "\303\251 new.txt"
`);
  assert.equal(rename.files[0].oldPath, "old name.txt");
  assert.equal(rename.files[0].path, "é new.txt");
  const longName = `${"漢".repeat(11)}.txt`;
  const encoded = Array.from(Buffer.from(longName), (byte) => `\\${byte.toString(8).padStart(3, "0")}`).join("");
  const long = parseGitPatch(`diff --git "a/${encoded}" "b/${encoded}"
old mode 100644
new mode 100755
`);
  assert.equal(long.files[0].path, longName);
});

test("keeps no-newline markers between hunk data and rejects truncated hunks", () => {
  const parsed = parseGitPatch(`diff --git a/value.txt b/value.txt
--- a/value.txt
+++ b/value.txt
@@ -1,2 +1,2 @@
-old
\\ No newline at end of file
+new
 keep
`);
  assert.equal(parsed.files[0].patch.includes("\\ No newline at end of file"), true);
  assert.throws(() => parseGitPatch(`diff --git a/value.txt b/value.txt
--- a/value.txt
+++ b/value.txt
@@ -1,2 +1,2 @@
-old
+new
`), /supported unified git patch/);
  assert.throws(() => parseGitPatch(`diff --git a/value.txt b/value.txt
--- a/value.txt
+++ b/value.txt
@@ -1,2 +1,2 @@
-old
+new
@@ -4 +4 @@
-before
+after
`), /supported unified git patch/);
});

test("rejects unsupported input and every hard cap", () => {
  assert.throws(() => parseGitPatch("@@ -1 +1 @@\n-a\n+b"), /supported unified git patch/);
  assert.throws(() => parseGitPatch("x".repeat(MAX_PATCH_BYTES + 1)), /too large/);
  assert.throws(() => parseGitPatch(Array(MAX_PATCH_LINES + 1).fill("line").join("\n")), /too many lines/);
  const file = (index) => `diff --git a/f${index} b/f${index}\n--- a/f${index}\n+++ b/f${index}\n@@ -1 +1 @@\n-a\n+b`;
  assert.throws(() => parseGitPatch(Array.from({ length: MAX_PATCH_FILES + 1 }, (_, index) => file(index)).join("\n")), /too many files/);
});

test("loads only canonical authorized upload paths without redirects or caching", async () => {
  const id = "550E8400-E29B-41D4-A716-446655440000";
  assert.equal(patchUploadPath(id), `/api/world/uploads/${id}`);
  for (const value of ["../secret", "https://example.com/patch", "550e8400e29b41d4a716446655440000"]) {
    assert.throws(() => patchUploadPath(value), /attachment is not valid/);
  }
  const controller = new AbortController();
  let call;
  await fetchPatchUpload(id, controller.signal, async (input, init) => {
    call = { input, init };
    return new Response("ok");
  });
  assert.equal(call.input, `/api/world/uploads/${id}`);
  assert.equal(call.init.cache, "no-store");
  assert.equal(call.init.redirect, "error");
  assert.equal(call.init.signal, controller.signal);
});
