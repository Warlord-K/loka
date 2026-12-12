import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, extname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const repo = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const BUILD_DIRS = new Set(["node_modules", "target", "binaries", ".git", "build", "DerivedData", "gen", ".claude"]);
const isBuildDir = (name) => BUILD_DIRS.has(name) || name.startsWith(".next");

let gitListing;
let existingListing;
const existsCache = new Map();
const textCache = new Map();

function fromGit() {
  if (gitListing !== undefined) return gitListing;
  const run = spawnSync("git", ["ls-files", "-z", "--cached", "--others", "--exclude-standard"], {
    cwd: repo,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
  });
  gitListing = run.status === 0 ? run.stdout.split("\0").filter(Boolean) : null;
  return gitListing;
}

function pathExists(absPath) {
  let ok = existsCache.get(absPath);
  if (ok === undefined) {
    ok = existsSync(absPath);
    existsCache.set(absPath, ok);
  }
  return ok;
}

function* walked(dir, includeHidden = false) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      const skip = includeHidden
        ? entry.name === ".git" || entry.name === "node_modules" || entry.name === "target" || entry.name.startsWith(".next")
        : isBuildDir(entry.name);
      if (!skip) yield* walked(path, includeHidden);
    } else if (entry.isFile()) {
      yield path;
    }
  }
}

export function repoListing() {
  if (existingListing !== undefined) return existingListing;
  const listing = fromGit();
  if (listing) {
    existingListing = listing.filter((rel) => pathExists(join(repo, rel.split("/").join(sep))));
    return existingListing;
  }
  const rootPrefix = `${repo}${sep}`;
  existingListing = [...walked(repo, true)].map((abs) => abs.slice(rootPrefix.length).split(sep).join("/"));
  return existingListing;
}

export function repoFiles(roots, extensions) {
  const wanted = (path) => extensions.has(extname(path));
  const listing = fromGit();
  if (!listing) return roots.flatMap((root) => [...walked(join(repo, root))].filter(wanted));
  const prefixes = roots.map((root) => (root.endsWith("/") ? root : `${root}/`));
  const out = [];
  for (const rel of listing) {
    if (!wanted(rel)) continue;
    if (!prefixes.some((prefix) => rel.startsWith(prefix))) continue;
    if (rel.split("/").some(isBuildDir)) continue;
    const abs = join(repo, rel.split("/").join(sep));
    if (pathExists(abs)) out.push(abs);
  }
  return out;
}

export function readRepoText(path) {
  let text = textCache.get(path);
  if (text === undefined) {
    text = readFileSync(path, "utf8");
    textCache.set(path, text);
  }
  return text;
}
