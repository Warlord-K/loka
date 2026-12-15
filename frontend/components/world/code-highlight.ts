import { highlightTree, tagHighlighter, tags as t } from "@lezer/highlight";
import type { Parser } from "@lezer/common";

export interface CodeSegment {
  text: string;
  cls: string;
}

const KEYWORD = "text-w-violet";
const STRING = "text-w-ok";
const NUMBER = "text-w-orange";
const COMMENT = "text-w-muted italic";
const FUNC = "text-w-link";
const TYPE = "text-w-sky";
const PROP = "text-w-text2";
const TAG = "text-w-danger";
const ADDED = "text-w-ok";
const REMOVED = "text-w-danger";
const META = "text-w-muted";

const HIGHLIGHT = tagHighlighter([
  { tag: [t.keyword, t.controlKeyword, t.moduleKeyword, t.operatorKeyword, t.definitionKeyword, t.modifier, t.self], class: KEYWORD },
  { tag: [t.string, t.special(t.string), t.regexp, t.character], class: STRING },
  { tag: [t.number, t.bool, t.null, t.atom], class: NUMBER },
  { tag: [t.comment, t.lineComment, t.blockComment, t.docComment], class: COMMENT },
  { tag: [t.function(t.variableName), t.function(t.propertyName), t.macroName], class: FUNC },
  { tag: [t.typeName, t.className, t.namespace, t.standard(t.typeName)], class: TYPE },
  { tag: [t.propertyName, t.attributeName, t.labelName], class: PROP },
  { tag: [t.tagName, t.angleBracket], class: TAG },
  { tag: [t.heading, t.strong], class: "font-semibold" },
  { tag: [t.emphasis], class: "italic" },
  { tag: [t.link, t.url], class: FUNC },
  { tag: [t.meta, t.processingInstruction], class: META },
]);

const ALIASES: Record<string, string> = {
  js: "javascript",
  jsx: "jsx",
  mjs: "javascript",
  cjs: "javascript",
  ts: "typescript",
  tsx: "tsx",
  typescript: "typescript",
  javascript: "javascript",
  py: "python",
  python: "python",
  rs: "rust",
  rust: "rust",
  json: "json",
  jsonc: "json",
  css: "css",
  scss: "css",
  html: "html",
  xml: "html",
  svg: "html",
  vue: "html",
  sql: "sql",
  psql: "sql",
  postgres: "sql",
  yaml: "yaml",
  yml: "yaml",
  md: "markdown",
  markdown: "markdown",
  sh: "shell",
  bash: "shell",
  zsh: "shell",
  shell: "shell",
  console: "shell",
  fish: "shell",
  ps1: "shell",
  powershell: "shell",
  diff: "diff",
  patch: "diff",
};

const LABELS: Record<string, string> = {
  javascript: "JavaScript",
  jsx: "JSX",
  typescript: "TypeScript",
  tsx: "TSX",
  python: "Python",
  rust: "Rust",
  json: "JSON",
  css: "CSS",
  html: "HTML",
  sql: "SQL",
  yaml: "YAML",
  markdown: "Markdown",
  shell: "Shell",
  diff: "Diff",
};

export function codeLanguage(lang: string | null | undefined): string | null {
  const key = lang?.trim().toLowerCase();
  if (!key) return null;
  return ALIASES[key] ?? key;
}

export function codeLabel(lang: string | null | undefined): string | null {
  const key = lang?.trim().toLowerCase();
  if (!key) return null;
  const known = ALIASES[key];
  if (known) return LABELS[known] ?? key;
  return key.length <= 16 ? key : null;
}

const PARSERS = new Map<string, Promise<Parser | null>>();

function loadParser(language: string): Promise<Parser | null> {
  const cached = PARSERS.get(language);
  if (cached) return cached;
  const loading: Promise<Parser | null> = (async () => {
    switch (language) {
      case "javascript":
        return (await import("@codemirror/lang-javascript")).javascriptLanguage.parser;
      case "jsx":
        return (await import("@codemirror/lang-javascript")).jsxLanguage.parser;
      case "typescript":
        return (await import("@codemirror/lang-javascript")).typescriptLanguage.parser;
      case "tsx":
        return (await import("@codemirror/lang-javascript")).tsxLanguage.parser;
      case "python":
        return (await import("@codemirror/lang-python")).pythonLanguage.parser;
      case "rust":
        return (await import("@codemirror/lang-rust")).rustLanguage.parser;
      case "json":
        return (await import("@codemirror/lang-json")).jsonLanguage.parser;
      case "css":
        return (await import("@codemirror/lang-css")).cssLanguage.parser;
      case "html":
        return (await import("@codemirror/lang-html")).htmlLanguage.parser;
      case "sql":
        return (await import("@codemirror/lang-sql")).StandardSQL.language.parser;
      case "yaml":
        return (await import("@codemirror/lang-yaml")).yamlLanguage.parser;
      case "markdown":
        return (await import("@codemirror/lang-markdown")).markdownLanguage.parser;
      default:
        return null;
    }
  })().catch(() => null);
  PARSERS.set(language, loading);
  return loading;
}

function fromParser(parser: Parser, code: string): CodeSegment[] {
  const out: CodeSegment[] = [];
  let at = 0;
  highlightTree(parser.parse(code), HIGHLIGHT, (from, to, cls) => {
    if (from > at) out.push({ text: code.slice(at, from), cls: "" });
    out.push({ text: code.slice(from, to), cls });
    at = to;
  });
  if (at < code.length) out.push({ text: code.slice(at), cls: "" });
  return out;
}

const SHELL_TOKEN = /(#[^\n]*)|("(?:[^"\\\n]|\\.)*"|'[^'\n]*')|(\$\{?[A-Za-z_][A-Za-z0-9_]*\}?)|(\s--?[A-Za-z][\w-]*)|(&&|\|\||[|;>])/g;

function shellLine(line: string): CodeSegment[] {
  const out: CodeSegment[] = [];
  const lead = line.match(/^(\s*)(\$ )?(sudo\s+)?([^\s|;&]+)/);
  let at = 0;
  if (lead) {
    const [whole, space, prompt, sudo, command] = lead;
    if (space) out.push({ text: space, cls: "" });
    if (prompt) out.push({ text: prompt, cls: META });
    if (sudo) out.push({ text: sudo, cls: KEYWORD });
    if (command && !command.startsWith("#")) {
      out.push({ text: command, cls: FUNC });
      at = whole.length;
    } else {
      at = whole.length - (command?.length ?? 0);
    }
  }
  const rest = line.slice(at);
  let last = 0;
  for (const m of rest.matchAll(SHELL_TOKEN)) {
    const index = m.index ?? 0;
    if (index > last) out.push({ text: rest.slice(last, index), cls: "" });
    const cls = m[1] ? COMMENT : m[2] ? STRING : m[3] ? NUMBER : m[4] ? KEYWORD : META;
    out.push({ text: m[0], cls });
    last = index + m[0].length;
  }
  if (last < rest.length) out.push({ text: rest.slice(last), cls: "" });
  return out;
}

function byLine(code: string, line: (text: string) => CodeSegment[]): CodeSegment[] {
  const out: CodeSegment[] = [];
  code.split("\n").forEach((text, i) => {
    if (i > 0) out.push({ text: "\n", cls: "" });
    out.push(...line(text));
  });
  return out;
}

function diffLine(line: string): CodeSegment[] {
  if (line.startsWith("+++") || line.startsWith("---") || line.startsWith("diff ") || line.startsWith("index ")) return [{ text: line, cls: META }];
  if (line.startsWith("@@")) return [{ text: line, cls: FUNC }];
  if (line.startsWith("+")) return [{ text: line, cls: ADDED }];
  if (line.startsWith("-")) return [{ text: line, cls: REMOVED }];
  return [{ text: line, cls: "" }];
}

export const CODE_HIGHLIGHT_LIMIT = 40_000;

export async function highlightCode(code: string, lang: string | null | undefined): Promise<CodeSegment[] | null> {
  const language = codeLanguage(lang);
  if (!language || code.length > CODE_HIGHLIGHT_LIMIT) return null;
  if (language === "shell") return byLine(code, shellLine);
  if (language === "diff") return byLine(code, diffLine);
  const parser = await loadParser(language);
  return parser ? fromParser(parser, code) : null;
}
