export const MAX_PATCH_BYTES = 1024 * 1024;
export const MAX_PATCH_FILES = 100;
export const MAX_PATCH_LINES = 8000;
const PATCH_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type PatchFileStatus = "modified" | "added" | "deleted" | "renamed" | "binary" | "metadata";

export interface PatchFile {
  id: string;
  path: string;
  oldPath: string | null;
  status: PatchFileStatus;
  patch: string;
  additions: number;
  deletions: number;
  detail: string | null;
}

export interface ParsedPatch {
  files: PatchFile[];
  additions: number;
  deletions: number;
}

export function patchUploadPath(uploadId: string): string {
  if (!PATCH_UUID.test(uploadId)) fail("This patch attachment is not valid.");
  return `/api/world/uploads/${encodeURIComponent(uploadId)}`;
}

export function fetchPatchUpload(uploadId: string, signal: AbortSignal, fetcher: typeof fetch = fetch): Promise<Response> {
  return fetcher(patchUploadPath(uploadId), { cache: "no-store", redirect: "error", signal });
}

function fail(message: string): never {
  throw new Error(message);
}

function decodeQuotedPath(raw: string): string {
  const body = raw.slice(1, -1);
  let out = "";
  for (let index = 0; index < body.length; index += 1) {
    const char = body[index];
    if (char !== "\\") {
      out += char;
      continue;
    }
    const escaped = body[++index];
    if (escaped === undefined) fail("This patch has an invalid file path.");
    if (/[0-7]/.test(escaped)) {
      const bytes: number[] = [];
      while (index < body.length && body[index] === "\\" && /[0-7]/.test(body[index + 1] ?? "")) index += 1;
      while (index < body.length && /[0-7]/.test(body[index])) {
        const octal = body.slice(index, index + 3);
        if (!/^[0-7]{3}$/.test(octal)) fail("This patch has an invalid file path.");
        bytes.push(Number.parseInt(octal, 8));
        index += 3;
        if (body[index] !== "\\" || !/[0-7]/.test(body[index + 1] ?? "")) break;
        index += 1;
      }
      index -= 1;
      try {
        out += new TextDecoder("utf-8", { fatal: true }).decode(new Uint8Array(bytes));
      } catch {
        fail("This patch has an invalid file path.");
      }
      continue;
    }
    const escapes: Record<string, string> = { "\\": "\\", '"': '"', n: "\n", r: "\r", t: "\t", b: "\b", f: "\f", v: "\v" };
    if (!(escaped in escapes)) fail("This patch has an invalid file path.");
    out += escapes[escaped];
  }
  return out;
}

function pathFromHeader(value: string): string | null {
  const raw = value.split("\t", 1)[0].trim();
  if (raw === "/dev/null") return null;
  let decoded = raw;
  if (raw.startsWith('"') && raw.endsWith('"')) {
    decoded = decodeQuotedPath(raw);
  }
  return decoded.replace(/^[ab]\//, "");
}

function renamePath(value: string): string {
  const raw = value.trim();
  return raw.startsWith('"') && raw.endsWith('"') ? decodeQuotedPath(raw) : raw;
}

function sectionPaths(header: string): { oldPath: string | null; path: string | null } {
  const body = header.slice("diff --git ".length);
  const quoted = body.match(/^("(?:[^"\\]|\\.)*") ("(?:[^"\\]|\\.)*")$/);
  if (quoted) return { oldPath: pathFromHeader(quoted[1]), path: pathFromHeader(quoted[2]) };
  const split = body.lastIndexOf(" b/");
  if (split < 0) return { oldPath: null, path: null };
  return { oldPath: pathFromHeader(body.slice(0, split)), path: pathFromHeader(body.slice(split + 1)) };
}

export function parseGitPatch(text: string): ParsedPatch {
  const bytes = new TextEncoder().encode(text).length;
  if (bytes > MAX_PATCH_BYTES) fail("This patch is too large to open here.");
  if (text.includes("\0")) fail("This file is not a supported unified git patch.");
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  if (lines.length > MAX_PATCH_LINES) fail("This patch has too many lines to open here.");
  const starts: number[] = [];
  for (let index = 0; index < lines.length; index += 1) if (lines[index].startsWith("diff --git ")) starts.push(index);
  if (!starts.length) fail("This file is not a supported unified git patch.");
  if (starts.length > MAX_PATCH_FILES) fail("This patch has too many files to open here.");

  const files = starts.map((start, sectionIndex): PatchFile => {
    const end = starts[sectionIndex + 1] ?? lines.length;
    const section = lines.slice(start, end);
    const given = sectionPaths(section[0]);
    let oldPath = given.oldPath;
    let path = given.path;
    let renamedFrom: string | null = null;
    let renamedTo: string | null = null;
    let status: PatchFileStatus = "modified";
    let binary = false;
    let inHunk = false;
    let endedHunk = false;
    let lastHunkData = false;
    let oldRemaining = 0;
    let newRemaining = 0;
    const patch: string[] = [];
    let additions = 0;
    let deletions = 0;

    for (const line of section.slice(1)) {
      if (line.startsWith("rename from ")) renamedFrom = renamePath(line.slice(12));
      else if (line.startsWith("rename to ")) renamedTo = renamePath(line.slice(10));
      else if (line.startsWith("new file mode ")) status = "added";
      else if (line.startsWith("deleted file mode ")) status = "deleted";
      else if (line.startsWith("Binary files ") || line === "GIT binary patch") binary = true;
      else if (!inHunk && line.startsWith("--- ")) oldPath = pathFromHeader(line.slice(4));
      else if (!inHunk && line.startsWith("+++ ")) path = pathFromHeader(line.slice(4));

      if (line.startsWith("@@")) {
        if (inHunk && (oldRemaining !== 0 || newRemaining !== 0)) fail("This file is not a supported unified git patch.");
        const header = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/);
        if (!header) fail("This file is not a supported unified git patch.");
        oldRemaining = header[2] === undefined ? 1 : Number(header[2]);
        newRemaining = header[4] === undefined ? 1 : Number(header[4]);
        inHunk = true;
        endedHunk = oldRemaining === 0 && newRemaining === 0;
        lastHunkData = false;
        patch.push(line);
        continue;
      }
      if (!inHunk) continue;
      if (line === "\\ No newline at end of file" && lastHunkData) {
        patch.push(line);
        lastHunkData = false;
        continue;
      }
      if (endedHunk) {
        inHunk = false;
        continue;
      }
      const prefix = line[0];
      if (prefix !== " " && prefix !== "+" && prefix !== "-") fail("This file is not a supported unified git patch.");
      patch.push(line);
      lastHunkData = true;
      if (prefix !== "+") oldRemaining -= 1;
      if (prefix !== "-") newRemaining -= 1;
      if (prefix === "+") additions += 1;
      else if (prefix === "-") deletions += 1;
      if (oldRemaining < 0 || newRemaining < 0) fail("This file is not a supported unified git patch.");
      endedHunk = oldRemaining === 0 && newRemaining === 0;
    }
    if (inHunk && (oldRemaining !== 0 || newRemaining !== 0)) fail("This file is not a supported unified git patch.");

    if (renamedFrom || renamedTo) {
      status = "renamed";
      oldPath = renamedFrom ?? oldPath;
      path = renamedTo ?? path;
    } else if (oldPath === null) status = "added";
    else if (path === null) status = "deleted";
    if (binary) status = "binary";
    else if (!patch.length && status === "modified") status = "metadata";
    const shownPath = path ?? oldPath;
    if (!shownPath) fail("This patch has an invalid file path.");
    const detail = status === "binary"
      ? "Binary file changed."
      : status === "renamed"
        ? `Renamed from ${oldPath ?? shownPath}.`
        : status === "metadata"
          ? "File metadata changed without text lines."
          : status === "added"
            ? "New file."
            : status === "deleted"
              ? "Deleted file."
              : null;
    return { id: `${sectionIndex}:${shownPath}`, path: shownPath, oldPath, status, patch: patch.join("\n"), additions, deletions, detail };
  });
  return {
    files,
    additions: files.reduce((sum, file) => sum + file.additions, 0),
    deletions: files.reduce((sum, file) => sum + file.deletions, 0),
  };
}

export async function boundedPatchBytes(response: Response): Promise<Uint8Array> {
  const stated = response.headers.get("content-length");
  if (stated && Number(stated) > MAX_PATCH_BYTES) fail("This patch is too large to open here.");
  if (!response.body) {
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > MAX_PATCH_BYTES) fail("This patch is too large to open here.");
    return bytes;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_PATCH_BYTES) {
      await reader.cancel();
      fail("This patch is too large to open here.");
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}
