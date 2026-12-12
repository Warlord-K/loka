"use client";

import { forwardRef, useCallback, useEffect, useImperativeHandle, useRef, useState } from "react";
import { autocompletion, closeBrackets, closeBracketsKeymap, completionKeymap } from "@codemirror/autocomplete";
import { history, historyKeymap, defaultKeymap, indentWithTab } from "@codemirror/commands";
import { bracketMatching, foldGutter, foldKeymap, HighlightStyle, indentOnInput, syntaxHighlighting } from "@codemirror/language";
import { css } from "@codemirror/lang-css";
import { html } from "@codemirror/lang-html";
import { javascript } from "@codemirror/lang-javascript";
import { json } from "@codemirror/lang-json";
import { markdown } from "@codemirror/lang-markdown";
import { python } from "@codemirror/lang-python";
import { rust } from "@codemirror/lang-rust";
import { sql } from "@codemirror/lang-sql";
import { yaml } from "@codemirror/lang-yaml";
import { goToNextChunk, goToPreviousChunk, MergeView, unifiedMergeView } from "@codemirror/merge";
import { highlightSelectionMatches, searchKeymap } from "@codemirror/search";
import { EditorState, Prec, type Extension, type Text, type Transaction } from "@codemirror/state";
import {
  crosshairCursor,
  drawSelection,
  dropCursor,
  EditorView,
  highlightActiveLine,
  highlightActiveLineGutter,
  highlightSpecialChars,
  keymap,
  lineNumbers,
  rectangularSelection,
  type ViewUpdate,
} from "@codemirror/view";
import { tags as t } from "@lezer/highlight";
import { vscodeKeymap } from "@replit/codemirror-vscode-keymap";
import { CaretRight, Columns, Rows, X } from "@phosphor-icons/react";
import { cn } from "@/lib/utils";
import { Shimmer } from "../shimmer";
import { isMac, Keys } from "../keycap";
import { wb, type WbChange } from "./bridge";
import { baseName, STATUS_COLOR, STATUS_WORD } from "./file-tree";
import { confirmAction } from "../confirm-dialog";
import { fileMediaKind, formatBytes, WorkbenchMediaViewer } from "./media-viewer";

export type TabMode = "code" | "diff" | "preview";
export interface Tab {
  path: string;
  mode: TabMode;
}

interface Doc {
  path: string;
  state: EditorState | null;
  saved: Text | null;
  sha: string | null;
  data: string | null;
  size: number;
  dirty: boolean;
  diskChanged: boolean;
  conflict: boolean;
  missing: boolean;
  binary: boolean;
  tooLarge: boolean;
  loading: boolean;
  error: string | null;
  base: string | null | undefined;
  baseSource: string | undefined;
  language: string;
  rev: number;
}

export interface EditorHandle {
  dirtyPaths: () => string[];
  saveActive: () => void;
  reveal: (path: string, line: number, column: number) => void;
}

const LANGUAGES: [RegExp, string, () => Extension][] = [
  [/\.(tsx)$/i, "TypeScript JSX", () => javascript({ jsx: true, typescript: true })],
  [/\.(ts|mts|cts)$/i, "TypeScript", () => javascript({ typescript: true })],
  [/\.(jsx)$/i, "JavaScript JSX", () => javascript({ jsx: true })],
  [/\.(js|mjs|cjs)$/i, "JavaScript", () => javascript()],
  [/\.rs$/i, "Rust", () => rust()],
  [/\.(py|pyi)$/i, "Python", () => python()],
  [/\.(json|jsonc|webmanifest)$/i, "JSON", () => json()],
  [/\.(md|mdx|markdown)$/i, "Markdown", () => markdown()],
  [/\.(css|scss|less)$/i, "CSS", () => css()],
  [/\.sql$/i, "SQL", () => sql()],
  [/\.(ya?ml)$/i, "YAML", () => yaml()],
  [/\.(html?|svg|xml)$/i, "HTML", () => html()],
];

export function languageFor(path: string): { name: string; extension: Extension } {
  const found = LANGUAGES.find(([re]) => re.test(path));
  return found ? { name: found[1], extension: found[2]() } : { name: "Plain text", extension: [] };
}

const highlight = HighlightStyle.define([
  { tag: [t.keyword, t.controlKeyword, t.moduleKeyword, t.operatorKeyword], color: "rgb(var(--w-term-5))" },
  { tag: [t.string, t.special(t.string), t.regexp], color: "rgb(var(--w-term-10))" },
  { tag: [t.number, t.bool, t.null, t.atom], color: "rgb(var(--w-term-11))" },
  { tag: [t.comment, t.lineComment, t.blockComment], color: "rgb(var(--w-term-dim))", fontStyle: "italic" },
  { tag: [t.function(t.variableName), t.function(t.propertyName)], color: "rgb(var(--w-term-4))" },
  { tag: [t.typeName, t.className, t.namespace], color: "rgb(var(--w-term-cursor))" },
  { tag: [t.propertyName, t.attributeName], color: "rgb(var(--w-term-11))" },
  { tag: [t.tagName, t.angleBracket], color: "rgb(var(--w-term-9))" },
  { tag: [t.definition(t.variableName)], color: "rgb(var(--w-term-15))" },
  { tag: [t.heading], color: "rgb(var(--w-term-cursor))", fontWeight: "bold" },
  { tag: [t.link, t.url], color: "rgb(var(--w-term-4))", textDecoration: "underline" },
  { tag: [t.emphasis], fontStyle: "italic" },
  { tag: [t.strong], fontWeight: "bold" },
  { tag: [t.invalid], color: "rgb(var(--w-term-1))" },
]);

const theme = EditorView.theme(
  {
    "&": { height: "100%", backgroundColor: "rgb(var(--w-term-bg))", color: "rgb(var(--w-term-text))", fontSize: "12.5px" },
    ".cm-scroller": { fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace", lineHeight: "1.55" },
    ".cm-content": { caretColor: "rgb(var(--w-term-cursor))" },
    ".cm-cursor, .cm-dropCursor": { borderLeftColor: "rgb(var(--w-term-cursor))", borderLeftWidth: "2px" },
    "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, ::selection": { backgroundColor: "rgb(var(--w-term-select)) !important" },
    ".cm-gutters": { backgroundColor: "rgb(var(--w-term-bg))", color: "rgb(var(--w-term-8))", border: "none" },
    ".cm-activeLineGutter": { backgroundColor: "rgb(var(--w-term-raise))", color: "rgb(var(--w-term-text))" },
    ".cm-activeLine": { backgroundColor: "rgb(var(--w-term-raise) / 0.4)" },
    ".cm-foldPlaceholder": { backgroundColor: "rgb(var(--w-term-line))", border: "none", color: "rgb(var(--w-term-text))" },
    ".cm-selectionMatch": { backgroundColor: "rgb(var(--w-term-3) / 0.22)" },
    ".cm-matchingBracket": { backgroundColor: "rgb(var(--w-term-select))", outline: "1px solid rgb(var(--w-term-dim))" },
    ".cm-searchMatch": { backgroundColor: "rgb(var(--w-term-cursor) / 0.27)", outline: "1px solid rgb(var(--w-term-cursor))" },
    ".cm-panels": { backgroundColor: "rgb(var(--w-term-bar))", color: "rgb(var(--w-term-text))", borderColor: "rgb(var(--w-term-line))" },
    ".cm-panel input, .cm-panel button": { color: "rgb(var(--w-term-text))", backgroundColor: "rgb(var(--w-term-bg))", border: "1px solid rgb(var(--w-term-line))", borderRadius: "4px" },
    ".cm-tooltip": { backgroundColor: "rgb(var(--w-term-raise))", border: "1px solid rgb(var(--w-term-line))", color: "rgb(var(--w-term-text))" },
    ".cm-tooltip-autocomplete > ul > li[aria-selected]": { backgroundColor: "rgb(var(--w-term-line))", color: "#fff" },
    "&.cm-merge-b .cm-changedLine, .cm-insertedLine": { backgroundColor: "rgb(var(--w-term-2) / 0.12)" },
    "&.cm-merge-b .cm-changedText, .cm-insertedLine .cm-changedText": { background: "rgb(var(--w-term-2) / 0.33)" },
    "&.cm-merge-a .cm-changedLine, .cm-deletedChunk": { backgroundColor: "rgb(var(--w-term-1) / 0.12)" },
    "&.cm-merge-a .cm-changedText, .cm-deletedChunk .cm-deletedText": { background: "rgb(var(--w-term-1) / 0.33)" },
    ".cm-changeGutter": { width: "3px", paddingLeft: "1px" },
    "&.cm-merge-b .cm-changedLineGutter, .cm-insertedLineGutter": { background: "rgb(var(--w-term-2))" },
    "&.cm-merge-a .cm-changedLineGutter, .cm-deletedLineGutter": { background: "rgb(var(--w-term-1))" },
    ".cm-collapsedLines": { backgroundColor: "rgb(var(--w-term-raise))", color: "rgb(var(--w-term-dim))" },
  },
  { dark: true },
);

const mergeTheme = EditorView.theme({
  "&.cm-mergeView, .cm-mergeView": { height: "100%" },
  ".cm-mergeViewEditors": { minHeight: "100%" },
  ".cm-mergeSpacer": { backgroundImage: "repeating-linear-gradient(-45deg, rgb(var(--w-term-raise)) 0 4px, rgb(var(--w-term-bg)) 4px 8px)" },
});

function baseSetup(language: Extension, onUpdate: (update: ViewUpdate) => void, onSave: () => void, readOnly = false): Extension {
  return [
    lineNumbers(),
    highlightActiveLineGutter(),
    highlightSpecialChars(),
    history(),
    foldGutter(),
    drawSelection(),
    dropCursor(),
    EditorState.allowMultipleSelections.of(true),
    EditorState.readOnly.of(readOnly),
    indentOnInput(),
    syntaxHighlighting(highlight, { fallback: true }),
    bracketMatching(),
    closeBrackets(),
    autocompletion(),
    rectangularSelection(),
    crosshairCursor(),
    highlightActiveLine(),
    highlightSelectionMatches(),
    Prec.highest(keymap.of([{ key: "Mod-s", preventDefault: true, run: () => (onSave(), true) }, { key: "Alt-ArrowDown", run: goToNextChunk }, { key: "Alt-ArrowUp", run: goToPreviousChunk }])),
    keymap.of([...vscodeKeymap, ...closeBracketsKeymap, ...searchKeymap, ...historyKeymap, ...foldKeymap, ...completionKeymap, ...defaultKeymap, indentWithTab]),
    language,
    theme,
    EditorView.updateListener.of(onUpdate),
  ];
}

function fresh(path: string): Doc {
  return {
    path,
    state: null,
    saved: null,
    sha: null,
    data: null,
    size: 0,
    dirty: false,
    diskChanged: false,
    conflict: false,
    missing: false,
    binary: false,
    tooLarge: false,
    loading: true,
    error: null,
    base: undefined,
    baseSource: undefined,
    language: languageFor(path).name,
    rev: 0,
  };
}

export const EditorPane = forwardRef<
  EditorHandle,
  {
    sessionKey: string;
    base: string | null;
    tabs: Tab[];
    active: string | null;
    changes: WbChange[];
    changesReady: boolean;
    refresh: { nonce: number; paths: string[] };
    split: boolean;
    onSplitChange: (split: boolean) => void;
    onActivate: (path: string) => void;
    onClose: (path: string) => void;
    onModeChange: (path: string, mode: TabMode) => void;
    onCursor: (info: { line: number; column: number; language: string } | null) => void;
    onDirtyChange: (paths: string[]) => void;
    onSaved: () => void;
    onError: (message: string) => void;
  }
>(function EditorPane(props, ref) {
  const { sessionKey, base, tabs, active, changes, changesReady, refresh, split, onSplitChange, onActivate, onClose, onModeChange, onError } = props;
  const docs = useRef(new Map<string, Doc>());
  const [, setVersion] = useState(0);
  const bump = useCallback(() => setVersion((v) => v + 1), []);
  const codeBox = useRef<HTMLDivElement>(null);
  const diffBox = useRef<HTMLDivElement>(null);
  const view = useRef<EditorView | null>(null);
  const shown = useRef<string | null>(null);
  const diff = useRef<{ destroy: () => void; path: string; focus: () => void } | null>(null);
  const activeRef = useRef(active);
  activeRef.current = active;
  const propsRef = useRef(props);
  propsRef.current = props;
  const sessionRef = useRef(sessionKey);
  sessionRef.current = sessionKey;

  const reportDirty = useCallback(() => {
    propsRef.current.onDirtyChange([...docs.current.values()].filter((d) => d.dirty).map((d) => d.path));
  }, []);

  const lastCursor = useRef("");
  const reportCursor = useCallback((state: EditorState | null, doc: Doc | null) => {
    if (!state || !doc) {
      if (lastCursor.current) propsRef.current.onCursor(null);
      lastCursor.current = "";
      return;
    }
    const head = state.selection.main.head;
    const line = state.doc.lineAt(head);
    const info = { line: line.number, column: head - line.from + 1, language: doc.language };
    const key = `${info.line}:${info.column}:${info.language}`;
    if (key === lastCursor.current) return;
    lastCursor.current = key;
    propsRef.current.onCursor(info);
  }, []);

  const afterChange = useCallback(
    (doc: Doc) => {
      const dirty = !!doc.state && !!doc.saved && !doc.state.doc.eq(doc.saved);
      if (dirty !== doc.dirty) {
        doc.dirty = dirty;
        bump();
        reportDirty();
      }
    },
    [bump, reportDirty],
  );

  const save = useCallback(
    async (path: string | null, force = false) => {
      const doc = path ? docs.current.get(path) : undefined;
      if (!doc?.state || doc.binary || doc.tooLarge) return;
      const text = doc.state.doc.toString();
      try {
        let sha = doc.missing ? null : doc.sha;
        if (force) sha = (await wb.read(sessionKey, doc.path).catch(() => null))?.sha ?? null;
        const result = await wb.write(sessionKey, doc.path, text, sha);
        if (result.conflict) {
          doc.conflict = true;
          bump();
          return;
        }
        doc.sha = result.sha;
        doc.saved = doc.state.doc;
        doc.missing = false;
        doc.conflict = false;
        doc.diskChanged = false;
        afterChange(doc);
        bump();
        propsRef.current.onSaved();
      } catch (error) {
        onError(error instanceof Error ? error.message : "Could not save.");
      }
    },
    [sessionKey, bump, afterChange, onError],
  );

  const saveRef = useRef(save);
  saveRef.current = save;

  const makeState = useCallback(
    (doc: Doc, text: string) =>
      EditorState.create({
        doc: text,
        extensions: baseSetup(
          languageFor(doc.path).extension,
          (update) => {
            if (shown.current !== doc.path || propsRef.current.tabs.find((tab) => tab.path === doc.path)?.mode === "diff") return;
            doc.state = update.state;
            if (update.docChanged) afterChange(doc);
            if (update.selectionSet || update.docChanged || update.focusChanged) reportCursor(update.state, doc);
          },
          () => void saveRef.current(doc.path),
        ),
      }),
    [afterChange, reportCursor],
  );

  const load = useCallback(
    async (doc: Doc, quiet = false) => {
      try {
        const file = await wb.read(sessionKey, doc.path);
        if (sessionRef.current !== sessionKey || docs.current.get(doc.path) !== doc) return;
        doc.loading = false;
        doc.binary = file.binary;
        doc.tooLarge = file.too_large;
        doc.size = file.size;
        doc.missing = false;
        doc.error = null;
        if (quiet && doc.sha === file.sha) return;
        doc.sha = file.sha;
        doc.data = file.data ?? null;
        if (file.text === null) {
          doc.state = null;
          doc.rev += 1;
          bump();
          return;
        }
        if (doc.state && quiet) {
          const tr = doc.state.update({ changes: { from: 0, to: doc.state.doc.length, insert: file.text } });
          if (view.current && shown.current === doc.path && view.current.state === doc.state) view.current.dispatch(tr);
          doc.state = tr.state;
        } else {
          doc.state = makeState(doc, file.text);
        }
        doc.saved = doc.state.doc;
        doc.diskChanged = false;
        doc.conflict = false;
        doc.rev += 1;
        afterChange(doc);
        bump();
      } catch (error) {
        if (sessionRef.current !== sessionKey || docs.current.get(doc.path) !== doc) return;
        doc.loading = false;
        const message = error instanceof Error ? error.message : "Could not open it.";
        if (/gone/i.test(message)) {
          doc.missing = true;
          doc.state = makeState(doc, "");
          doc.saved = doc.state.doc;
          doc.sha = null;
        } else doc.error = message;
        bump();
      }
    },
    [sessionKey, bump, makeState, afterChange],
  );

  const fetchingBase = useRef(new WeakMap<Doc, { token: symbol; source: string }>());
  const ensureBase = useCallback(
    async (doc: Doc) => {
      const source = changes.find((c) => c.path === doc.path)?.old_path ?? doc.path;
      const sourceKey = JSON.stringify([base, source]);
      const current = fetchingBase.current.get(doc);
      if (doc.baseSource === sourceKey && (doc.base !== undefined || current?.source === sourceKey)) return;
      const hadBase = doc.base !== undefined;
      doc.base = undefined;
      doc.baseSource = sourceKey;
      const request = Symbol();
      fetchingBase.current.set(doc, { token: request, source: sourceKey });
      if (hadBase) bump();
      let changed = false;
      try {
        const result = await wb.base(sessionKey, source, base);
        if (fetchingBase.current.get(doc)?.token === request && sessionRef.current === sessionKey && docs.current.get(doc.path) === doc) {
          doc.base = result.exists && result.text !== null ? result.text : null;
          changed = true;
        }
      } catch {
        if (fetchingBase.current.get(doc)?.token === request && sessionRef.current === sessionKey && docs.current.get(doc.path) === doc) {
          doc.base = null;
          changed = true;
        }
      }
      if (fetchingBase.current.get(doc)?.token === request) fetchingBase.current.delete(doc);
      if (changed) bump();
    },
    [changes, sessionKey, base, bump],
  );
  const ensureBaseRef = useRef(ensureBase);
  ensureBaseRef.current = ensureBase;

  useEffect(() => {
    const open = new Set(tabs.map((tab) => tab.path));
    for (const path of [...docs.current.keys()]) if (!open.has(path)) docs.current.delete(path);
    const tab = tabs.find((item) => item.path === active);
    if (tab) {
      let doc = docs.current.get(tab.path);
      if (!doc) {
        doc = fresh(tab.path);
        docs.current.set(tab.path, doc);
        void load(doc);
      }
      if (tab.mode === "diff" && changesReady) void ensureBase(doc);
    }
    reportDirty();
  }, [tabs, active, changesReady, load, ensureBase, reportDirty]);

  useEffect(() => {
    if (!refresh.nonce) return;
    const touched = new Set(refresh.paths);
    for (const doc of docs.current.values()) {
      if (!touched.has(doc.path)) continue;
      if (doc.dirty) {
        wb.read(sessionKey, doc.path)
          .then((file) => {
            if (sessionRef.current !== sessionKey || docs.current.get(doc.path) !== doc) return;
            if (file.sha !== doc.sha) {
              doc.diskChanged = true;
              bump();
            }
          })
          .catch(() => {
            if (sessionRef.current !== sessionKey || docs.current.get(doc.path) !== doc) return;
            doc.diskChanged = true;
            bump();
          });
      } else void load(doc, true);
      doc.base = undefined;
      doc.baseSource = undefined;
      fetchingBase.current.delete(doc);
      if (doc.path === activeRef.current && propsRef.current.tabs.find((tab) => tab.path === doc.path)?.mode === "diff" && propsRef.current.changesReady) void ensureBaseRef.current(doc);
    }
  }, [refresh, sessionKey, load, bump]);

  const activeTab = tabs.find((tab) => tab.path === active) ?? null;
  const activeDoc = active ? docs.current.get(active) ?? null : null;
  const mediaKind = active ? fileMediaKind(active) : null;
  const rawMode = activeTab?.mode ?? (mediaKind ? "preview" : "code");
  const mode: TabMode = activeDoc?.binary && mediaKind ? "preview" : rawMode === "preview" && !mediaKind ? "code" : rawMode;
  const modes: readonly TabMode[] = mediaKind ? (activeDoc?.binary ? (["preview"] as const) : (["preview", "code", "diff"] as const)) : (["code", "diff"] as const);
  const canPreviewMedia = !!mediaKind && (!activeDoc || !activeDoc.binary || !!activeDoc.data);
  const change = changes.find((c) => c.path === active) ?? null;

  useEffect(() => {
    if (!codeBox.current || view.current) return;
    view.current = new EditorView({ parent: codeBox.current, state: EditorState.create({ doc: "", extensions: [theme, EditorState.readOnly.of(true)] }) });
    return () => {
      view.current?.destroy();
      view.current = null;
    };
  }, []);

  const focusedPath = useRef<string | null>(null);
  const hasState = !!activeDoc?.state;
  const activeRev = activeDoc?.rev ?? 0;
  useEffect(() => {
    const v = view.current;
    const doc = active ? docs.current.get(active) : undefined;
    if (!v) return;
    if (!doc?.state || mode !== "code") {
      shown.current = null;
      if (!doc) reportCursor(null, null);
      if (mode !== "code") focusedPath.current = null;
      return;
    }
    if (v.state !== doc.state) v.setState(doc.state);
    shown.current = doc.path;
    reportCursor(doc.state, doc);
    if (focusedPath.current !== doc.path) {
      focusedPath.current = doc.path;
      requestAnimationFrame(() => v.focus());
    }
  }, [active, mode, hasState, activeRev, reportCursor]);

  const baseText = activeDoc?.base;
  const docReady = !!activeDoc?.state && !activeDoc.loading;
  const rev = activeDoc?.rev ?? 0;
  useEffect(() => {
    diff.current?.destroy();
    diff.current = null;
    const box = diffBox.current;
    const doc = activeDoc;
    if (!box || mode !== "diff" || !doc?.state || baseText === undefined || !docReady) return;
    const language = languageFor(doc.path).extension;
    const sync = (trs: readonly Transaction[], state: EditorState) => {
      for (const tr of trs) if (tr.docChanged && doc.state) doc.state = doc.state.update({ changes: tr.changes }).state;
      afterChange(doc);
      reportCursor(state, doc);
    };
    const onUpdate = (update: ViewUpdate) => {
      if (update.docChanged) sync(update.transactions, update.state);
      else if (update.selectionSet) reportCursor(update.state, doc);
    };
    const onSave = () => void saveRef.current(doc.path);
    const text = doc.state.doc.toString();
    const original = baseText ?? "";
    if (split) {
      const merge = new MergeView({
        a: { doc: original, extensions: [baseSetup(language, () => {}, onSave, true), EditorView.editable.of(false), mergeTheme] },
        b: { doc: text, extensions: [baseSetup(language, onUpdate, onSave), mergeTheme] },
        parent: box,
        gutter: true,
        highlightChanges: true,
        collapseUnchanged: { margin: 4, minSize: 10 },
      });
      merge.dom.classList.add("h-full");
      diff.current = { destroy: () => merge.destroy(), path: doc.path, focus: () => merge.b.focus() };
      requestAnimationFrame(() => merge.b.focus());
    } else {
      const v = new EditorView({
        parent: box,
        state: EditorState.create({
          doc: text,
          extensions: [baseSetup(language, onUpdate, onSave), unifiedMergeView({ original, gutter: true, highlightChanges: true, mergeControls: false })],
        }),
      });
      diff.current = { destroy: () => v.destroy(), path: doc.path, focus: () => v.focus() };
      requestAnimationFrame(() => v.focus());
    }
    return () => {
      diff.current?.destroy();
      diff.current = null;
    };
  }, [mode, active, split, baseText, docReady, rev, afterChange, reportCursor]);

  useImperativeHandle(
    ref,
    () => ({
      dirtyPaths: () => [...docs.current.values()].filter((d) => d.dirty).map((d) => d.path),
      saveActive: () => void saveRef.current(activeRef.current),
      reveal: (path, line, column) => {
        const go = (attempt = 0) => {
          const doc = docs.current.get(path);
          const v = view.current;
          if (!doc?.state || !v || shown.current !== path) {
            if (attempt < 40) setTimeout(() => go(attempt + 1), 50);
            return;
          }
          const target = doc.state.doc.line(Math.min(Math.max(1, line), doc.state.doc.lines));
          const pos = Math.min(target.to, target.from + Math.max(0, column - 1));
          v.dispatch({ selection: { anchor: pos }, effects: EditorView.scrollIntoView(pos, { y: "center" }) });
          v.focus();
        };
        go();
      },
    }),
    [],
  );

  const close = async (path: string) => {
    const doc = docs.current.get(path);
    if (doc?.dirty && !(await confirmAction(`${baseName(path)} has unsaved changes. Close it anyway?`, { action: "Close", danger: true }))) return;
    onClose(path);
  };

  const resolveConflict = async (keepMine: boolean) => {
    if (!activeDoc) return;
    if (keepMine) await save(activeDoc.path, true);
    else {
      activeDoc.state = null;
      activeDoc.dirty = false;
      await load(activeDoc);
      reportDirty();
    }
  };

  const crumbs = active ? active.split("/") : [];

  return (
    <div className="flex h-full min-h-0 flex-col bg-w-term-bg">
      <div className="flex h-9 shrink-0 items-stretch overflow-x-auto border-b border-w-term-line bg-w-term-bar px-1 scrollbar-none">
        {tabs.map((tab) => {
          const doc = docs.current.get(tab.path);
          const letter = changes.find((c) => c.path === tab.path)?.status;
          return (
            <div
              key={tab.path}
              role="tab"
              aria-selected={tab.path === active}
              onClick={() => onActivate(tab.path)}
              onAuxClick={(e) => e.button === 1 && close(tab.path)}
              title={tab.path}
              className={cn(
                "group relative my-1 flex max-w-56 shrink-0 cursor-pointer items-center gap-1.5 rounded-md px-2.5 text-w-xs outline-hidden after:absolute after:inset-x-2 after:bottom-0 after:h-0.5 after:rounded-t-sm focus-visible:ring-1 focus-visible:ring-inset focus-visible:ring-w-term-cursor/70",
                tab.path === active ? "bg-w-term-bg text-w-term-text after:bg-w-term-cursor" : "text-w-term-dim after:bg-transparent hover:bg-w-term-raise",
              )}
            >
              {tab.mode === "diff" && <span className="rounded-md bg-w-term-line px-1 text-w-3xs text-w-term-cursor font-semibold tracking-[0.01em]">diff</span>}
              <span className={cn("truncate", letter && STATUS_COLOR[letter])}>{baseName(tab.path)}</span>
              {letter && <span className={cn("font-mono text-w-3xs font-bold", STATUS_COLOR[letter])}>{letter}</span>}
              {doc?.diskChanged && <span title="Changed on disk" className="font-mono text-w-3xs font-semibold text-w-term-blue">disk</span>}
              <button
                type="button"
                aria-label={`Close ${baseName(tab.path)}`}
                onClick={(e) => {
                  e.stopPropagation();
                  close(tab.path);
                }}
                className="grid h-4 w-4 place-items-center rounded-md text-w-term-dim hover:bg-w-term-line hover:text-w-term-text"
              >
                {doc?.dirty ? <span className="font-mono text-w-xs font-semibold text-w-term-text group-hover:hidden">*</span> : null}
                <X size={10} weight="bold" className={cn(doc?.dirty && "hidden group-hover:block")} />
              </button>
            </div>
          );
        })}
      </div>
      {active && (
        <div className="flex h-9 shrink-0 items-center gap-2 border-b border-w-term-line bg-w-term-bg/50 px-3 text-w-xs text-w-term-dim">
          <span className="flex min-w-0 flex-1 items-center gap-1 truncate">
            {crumbs.map((part, i) => (
              <span key={i} className="flex items-center gap-1">
                {i > 0 && <CaretRight size={9} />}
                <span className={cn(i === crumbs.length - 1 && "text-w-term-text")}>{part}</span>
              </span>
            ))}
            {change && (
              <span className={cn("ml-2 rounded-md bg-w-term-raise px-1.5 text-w-2xs", STATUS_COLOR[change.status])}>
                {STATUS_WORD[change.status]}
                {change.old_path ? ` from ${change.old_path}` : ""}
              </span>
            )}
          </span>
          {mode === "diff" && (
            <span className="flex h-7 overflow-hidden rounded-md border border-w-term-line bg-w-term-bar">
              <button type="button" title="Side by side" aria-label="Side by side diff" aria-pressed={split} onClick={() => onSplitChange(true)} className={cn("grid w-7 place-items-center", split ? "bg-w-term-line text-w-term-text" : "hover:bg-w-term-raise")}>
                <Columns size={12} />
              </button>
              <button type="button" title="Inline" aria-label="Inline diff" aria-pressed={!split} onClick={() => onSplitChange(false)} className={cn("grid w-7 place-items-center", !split ? "bg-w-term-line text-w-term-text" : "hover:bg-w-term-raise")}>
                <Rows size={12} />
              </button>
            </span>
          )}
          {modes.length > 1 && (
            <span className="flex h-7 overflow-hidden rounded-md border border-w-term-line bg-w-term-bar p-0.5">
              {modes.map((m) => (
                <button key={m} type="button" aria-pressed={mode === m} onClick={() => onModeChange(active, m)} className={cn("rounded px-2 capitalize", mode === m ? "bg-w-term-line font-semibold text-w-term-text" : "hover:bg-w-term-raise")}>
                  {m === "code" ? "Code" : m === "diff" ? "Diff" : "Preview"}
                </button>
              ))}
            </span>
          )}
        </div>
      )}
      {activeDoc?.conflict && (
        <div className="flex flex-wrap items-center gap-2 border-b border-w-term-red/40 bg-w-term-red/15 px-3 py-1.5 text-w-xs text-w-term-text">
          <span className="flex-1">This file changed on disk after you opened it. Your edits are not saved yet.</span>
          <button type="button" onClick={() => void resolveConflict(false)} className="rounded-md border border-w-term-red px-2 py-0.5 hover:bg-w-term-red/20">
            Reload
          </button>
          <button type="button" onClick={() => void resolveConflict(true)} className="rounded-md bg-w-term-red px-2 py-0.5 text-w-term-bar hover:bg-w-term-red/85">
            Keep mine
          </button>
        </div>
      )}
      {activeDoc?.diskChanged && !activeDoc.conflict && (
        <div className="flex items-center gap-2 border-b border-w-term-blue/40 bg-w-term-blue/10 px-3 py-1 text-w-xs text-w-term-text">
          <span className="flex-1">Changed on disk while you were editing. Saving will ask before it overwrites.</span>
          <button type="button" onClick={() => void resolveConflict(false)} className="rounded-md border border-w-term-blue px-2 py-0.5 hover:bg-w-term-blue/20">
            Load theirs
          </button>
        </div>
      )}
      <div className="relative min-h-0 flex-1">
        <div ref={codeBox} className={cn("absolute inset-0", (mode !== "code" || !activeDoc?.state) && "invisible")} />
        <div ref={diffBox} className={cn("absolute inset-0 overflow-auto", mode !== "diff" && "hidden")} />
        {active && activeDoc && mode === "preview" && canPreviewMedia && !activeDoc.loading && !activeDoc.tooLarge && !activeDoc.error && (
          <div className="absolute inset-0">
            <WorkbenchMediaViewer path={active} size={activeDoc.size} data={activeDoc.data} text={activeDoc.state?.doc.toString() ?? null} />
          </div>
        )}
        {!active && (
          <div className="absolute inset-0 grid place-items-center p-6 text-center">
            <div className="flex max-w-sm flex-col items-center">
              <p className="text-w-lg font-semibold tracking-[-0.01em] text-w-term-text">Open a file to start</p>
              <p className="mt-1.5 text-w-sm leading-relaxed text-w-term-dim">Pick a file or a change in the explorer.</p>
              <dl className="mt-5 grid grid-cols-[auto_1fr] items-center gap-x-4 gap-y-2.5 text-left text-w-xs text-w-term-dim">
                <dt className="flex justify-end"><Keys keys={[isMac() ? "⌘" : "Ctrl", "P"]} size="sm" className="gap-0.5 [&>kbd]:border-w-term-line [&>kbd]:border-b-w-term-dim/60 [&>kbd]:bg-w-term-raise [&>kbd]:text-w-term-text" /></dt>
                <dd>Find any file</dd>
                <dt className="flex justify-end"><Keys keys={["[", "]"]} size="sm" className="gap-0.5 [&>kbd]:border-w-term-line [&>kbd]:border-b-w-term-dim/60 [&>kbd]:bg-w-term-raise [&>kbd]:text-w-term-text" /></dt>
                <dd>Previous or next change</dd>
                <dt className="flex justify-end"><Keys keys={[isMac() ? "⌘" : "Ctrl", "B"]} size="sm" className="gap-0.5 [&>kbd]:border-w-term-line [&>kbd]:border-b-w-term-dim/60 [&>kbd]:bg-w-term-raise [&>kbd]:text-w-term-text" /></dt>
                <dd>Show or hide the explorer</dd>
              </dl>
            </div>
          </div>
        )}
        {activeDoc && (activeDoc.loading || activeDoc.tooLarge || activeDoc.error || (activeDoc.binary && !canPreviewMedia) || (mode === "diff" && activeDoc.base === undefined)) && (
          <div className="absolute inset-0 grid place-items-center bg-w-term-bg text-w-sm text-w-term-dim">
            {activeDoc.error ?? (activeDoc.loading || activeDoc.base === undefined ? <Shimmer>Opening</Shimmer> : activeDoc.binary ? `Binary file (${formatBytes(activeDoc.size)}) cannot be displayed here.` : "This file is over 5 MB, too big to open here.")}
          </div>
        )}
        {activeDoc?.missing && mode === "code" && (
          <div className="pointer-events-none absolute right-3 top-2 rounded-md bg-w-term-red/15 px-2 py-0.5 text-w-2xs text-w-term-text">Deleted on disk. Saving brings it back.</div>
        )}
      </div>
    </div>
  );
});
