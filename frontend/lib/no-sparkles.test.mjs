import { test } from "node:test";
import assert from "node:assert/strict";
import { relative } from "node:path";
import { fileURLToPath } from "node:url";
import { readRepoText, repo, repoFiles } from "./repo-files.mjs";

const here = fileURLToPath(import.meta.url);
const ROOTS = ["frontend", "desktop", "ios", "agent", "shared", "api", "docs", "skills"];
const TEXT = new Set([".ts", ".tsx", ".js", ".mjs", ".cjs", ".jsx", ".css", ".swift", ".rs", ".txt", ".md", ".mdx", ".html", ".svg", ".py", ".yaml", ".yml", ".plist", ".sh"]);
const SPARKLE_EMOJI = String.fromCodePoint(0x2728);
const BANNED = [
  { name: "sparkle icon", pattern: new RegExp(["spar", "kle"].join(""), "i") },
  { name: "sparkles emoji", pattern: new RegExp(SPARKLE_EMOJI, "u") },
  { name: "magic wand with sparkles", pattern: new RegExp(["Magic", "Wand"].join(""), "") },
  { name: "SF Symbol wand with stars", pattern: new RegExp(["wand", "and", "stars"].join("\\."), "") },
];
const QUICK_CHECK = new RegExp([["spar", "kle"].join(""), SPARKLE_EMOJI, ["Magic", "Wand"].join(""), ["wand", "and", "stars"].join("\\.")].join("|"), "iu");

test("no sparkles icon or emoji anywhere in the app, prompts or docs", () => {
  const found = [];
  for (const path of repoFiles(ROOTS, TEXT)) {
    if (path === here) continue;
    const text = readRepoText(path);
    if (!QUICK_CHECK.test(text)) continue;
    const lines = text.split("\n");
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      for (const { name, pattern } of BANNED) {
        if (pattern.test(line)) found.push(`${relative(repo, path)}:${i + 1} ${name}`);
      }
    }
  }
  assert.deepEqual(found, [], "Pick an icon from MeaningIcon (frontend/lib/meaning-icons.ts) or MeaningSymbol (ios/App/MeaningSymbol.swift) that says what the thing means.");
});
