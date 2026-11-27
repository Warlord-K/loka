import { spawnSync } from "node:child_process";
import { existsSync, readdirSync } from "node:fs";
import { dirname, extname, join, sep } from "node:path";
import { fileURLToPath } from "node:url";

export const repo = join(dirname(fileURLToPath(import.meta.url)), "..", "..");

const BUILD_DIRS = new Set(["node_modules", "target", "binaries", ".git", "build", "DerivedData", "gen", ".claude"]);
const isBuildDir = (name) => BUILD_DIRS.has(name) || name.startsWith(".next");

let gitListing;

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

function* walked(dir) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const entry of entries) {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      if (!isBuildDir(entry.name)) yield* walked(path);
    } else if (entry.isFile()) {
      yield path;
    }
  }
}

export function repoFiles(roots, extensions) {
  const wanted = (path) => extensions.has(extname(path));
  const listing = fromGit();
  if (!listing) return roots.flatMap((root) => [...walked(join(repo, root))].filter(wanted));
  const prefixes = roots.map((root) => (root.endsWith("/") ? root : `${root}/`));
  return listing
    .filter((path) => prefixes.some((prefix) => path.startsWith(prefix)) && wanted(path))
    .filter((path) => !path.split("/").some(isBuildDir))
    .map((path) => join(repo, path.split("/").join(sep)))
    .filter((path) => existsSync(path));
}
