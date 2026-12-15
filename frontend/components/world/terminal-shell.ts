"use client";

import { Terminal } from "@xterm/xterm";
import { FitAddon } from "@xterm/addon-fit";
import { bindTerminalKeys, type KeyProfile, type TerminalAction } from "@/lib/terminal-keys";
import { isDesktopApp } from "@/lib/desktop";
import type { TerminalQuote } from "@/lib/terminal-context";
import { settleRemoteOpen } from "@/lib/terminal-close";
import { NativeShellLifecycle, type NativeAttachLease, type NativeCloseResult } from "@/lib/terminal-lifecycle";
import type { ShellPhase, Typed } from "@/lib/terminal-type";
import { worldApi } from "@/lib/world";
import { wb, type TermEvent, type WbTerm } from "./workbench/bridge";

const RUN_WAIT_MS = 120_000;
const RUN_QUIET_MS = 900;
const RUN_CAP_MS = 20_000;
const RUN_OUTPUT_CHARS = 2000;
const KEEPALIVE_MS = 30_000;
import { loadTerminalFont, readTerminal, reducedMotion, selectionSpot, TERMINAL_FONTS, terminalFontSize, terminalTheme, typeCommand } from "./terminal-surface";

function b64ToBytes(data: string): Uint8Array {
  const fromBase64 = (Uint8Array as typeof Uint8Array & { fromBase64?: (value: string) => Uint8Array }).fromBase64;
  if (fromBase64) return fromBase64(data);
  const raw = atob(data);
  const bytes = new Uint8Array(raw.length);
  for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
  return bytes;
}

export function closeLabel(reason: string): string {
  switch (reason) {
    case "idle":
      return "closed after a while without input";
    case "browser_closed":
      return "you closed the terminal";
    case "runner_closed":
      return "device disconnected";
    case "shell_exited":
      return "shell exited";
    case "never_connected":
      return "device never picked it up";
    default:
      return reason.replace(/_/g, " ");
  }
}

export type ShellEvents = {
  changed: (id: string) => void;
  shortcut: (id: string, action: TerminalAction) => void;
  focused: (id: string) => void;
  selection: (id: string, spot: { x: number; y: number } | null) => void;
  native: (id: string, native: string | null) => void;
};

export type LocalOpener = (cols: number, rows: number, reattach: string | null, onEvent: (event: TermEvent) => void) => Promise<WbTerm>;

export const homeShell: LocalOpener = (cols, rows, reattach, onEvent) => wb.homeTermOpen(cols, rows, reattach, onEvent);

export function workshopShell(sessionKey: string): LocalOpener {
  return (cols, rows, reattach, onEvent) => wb.termOpen(sessionKey, cols, rows, reattach, onEvent);
}

export type ShellState = { phase: ShellPhase; detail: string; device: string | null; title: string };

const nativeShells = new NativeShellLifecycle();

export function shellHeld(native: string, owner?: Shell): boolean {
  return nativeShells.occupied(native, owner);
}

export function closeUnownedNative(native: string): Promise<NativeCloseResult> {
  return nativeShells.close(native, null, wb.termClose);
}

export type ShellCloseResult = { status: "closed" | "protected" | "failed"; error?: string };

export class Shell {
  readonly id: string;
  readonly host: HTMLDivElement;
  readonly term: Terminal;
  private readonly fitter: FitAddon;
  private events: ShellEvents;
  private readonly cleanups: (() => void)[] = [];
  private readonly resizeObserver: ResizeObserver;
  private suspended = false;
  private socket: WebSocket | null = null;
  private remoteSessionId: string | null = null;
  private remoteOpening: ReturnType<typeof worldApi.openTerminal> | null = null;
  private nativeId: string | null = null;
  private pendingNativeId: string | null = null;
  private localOpening: Promise<WbTerm> | null = null;
  private localOpener: LocalOpener | null = null;
  private fitFrame: number | null = null;
  private sentSize: { target: string | WebSocket; cols: number; rows: number } | null = null;
  private protectedCloseNative: string | null = null;
  private closing: Promise<ShellCloseResult> | null = null;
  private generation = 0;
  private keepalive: number | null = null;
  private keepaliveCleanup: (() => void) | null = null;
  private typing = 0;
  private waiting: { command: string; generation: number; done: (result: Typed | null) => void } | null = null;
  private disposed = false;
  private font = TERMINAL_FONTS;
  private requestedFont: string | undefined;
  private scale = 1;
  phase: ShellPhase = "idle";
  detail = "";
  device: string | null = null;
  title = "";
  shell: string | null = null;
  liveSince = 0;

  constructor(id: string, events: ShellEvents, profile: KeyProfile, font = "") {
    this.id = id;
    this.events = events;
    this.host = document.createElement("div");
    this.host.className = "h-full w-full";
    this.term = new Terminal({
      fontFamily: TERMINAL_FONTS,
      fontSize: terminalFontSize(),
      lineHeight: 1.2,
      letterSpacing: 0,
      theme: terminalTheme(),
      cursorBlink: !reducedMotion(),
      cursorStyle: "block",
      cursorInactiveStyle: "outline",
      scrollback: 8000,
      macOptionIsMeta: true,
      allowProposedApi: true,
      drawBoldTextInBrightColors: false,
      minimumContrastRatio: 1,
    });
    this.fitter = new FitAddon();
    this.term.loadAddon(this.fitter);
    bindTerminalKeys(this.term, (action) => this.events.shortcut(this.id, action), profile);
    const parking = document.createElement("div");
    parking.className = "fixed left-[-9999px] top-0 h-[300px] w-[800px]";
    document.body.appendChild(parking);
    parking.appendChild(this.host);
    const offscreenCanvas = isDesktopApp() ? Object.getOwnPropertyDescriptor(window, "OffscreenCanvas") : undefined;
    if (offscreenCanvas?.configurable) Reflect.deleteProperty(window, "OffscreenCanvas");
    try {
      this.term.open(this.host);
    } finally {
      if (offscreenCanvas?.configurable) Object.defineProperty(window, "OffscreenCanvas", offscreenCanvas);
      parking.remove();
    }
    this.term.registerCharacterJoiner((text) =>
      Array.from(text.matchAll(/\p{Regional_Indicator}{2}/gu), (match) => [match.index, match.index + match[0].length]),
    );
    this.setFont(font);
    const textarea = this.term.textarea;
    const onFocus = () => this.events.focused(this.id);
    textarea?.addEventListener("focus", onFocus);
    this.cleanups.push(() => textarea?.removeEventListener("focus", onFocus));
    let placedSelection = false;
    const place = () => {
      const picked = this.term.hasSelection() && this.term.getSelection().trim();
      placedSelection = !!picked;
      this.events.selection(this.id, picked ? selectionSpot(this.term, this.host.querySelector(".xterm-screen")) : null);
    };
    const selecting = this.term.onSelectionChange(place);
    const scrolling = this.term.onScroll(() => {
      if (this.term.hasSelection() || placedSelection) place();
    });
    const input = this.term.onData((data) => this.send(data));
    const resized = this.term.onResize(({ cols, rows }) => this.sendSize(cols, rows));
    const titled = this.term.onTitleChange((title) => {
      const next = title.replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 80);
      if (next === this.title) return;
      this.title = next;
      this.events.changed(this.id);
    });
    this.cleanups.push(() => {
      titled.dispose();
      selecting.dispose();
      scrolling.dispose();
      input.dispose();
      resized.dispose();
    });
    this.resizeObserver = new ResizeObserver(() => this.scheduleFit());
    this.resizeObserver.observe(this.host);
    this.cleanups.push(() => {
      this.resizeObserver.disconnect();
      if (this.fitFrame !== null) {
        window.cancelAnimationFrame(this.fitFrame);
        this.fitFrame = null;
      }
    });
  }

  setEvents(events: ShellEvents) {
    this.events = events;
  }

  setSuspended(suspended: boolean) {
    if (this.disposed || this.suspended === suspended) return;
    this.suspended = suspended;
    if (suspended) {
      this.resizeObserver.disconnect();
      if (this.fitFrame !== null) {
        window.cancelAnimationFrame(this.fitFrame);
        this.fitFrame = null;
      }
      this.term.options.cursorBlink = false;
      return;
    }
    this.term.options.cursorBlink = !reducedMotion();
    this.resizeObserver.observe(this.host);
    this.scheduleFit();
  }

  get state(): ShellState {
    return { phase: this.phase, detail: this.detail, device: this.device, title: this.title };
  }

  get busy(): boolean {
    return this.phase === "starting" || this.phase === "connecting" || this.phase === "live";
  }

  get native(): string | null {
    return this.nativeId ?? this.pendingNativeId;
  }

  get pendingNative(): string | null {
    return this.pendingNativeId;
  }

  get closingNow(): boolean {
    return this.closing !== null;
  }

  fit() {
    if (this.fitFrame !== null) {
      window.cancelAnimationFrame(this.fitFrame);
      this.fitFrame = null;
    }
    if (this.disposed || this.suspended || !this.host.isConnected || this.host.clientWidth === 0 || this.host.clientHeight === 0) return;
    const size = Math.max(2, Math.round(terminalFontSize() * this.scale * 100) / 100);
    if (this.term.options.fontSize !== size) this.term.options.fontSize = size;
    if (this.term.options.fontFamily !== this.font) this.term.options.fontFamily = this.font;
    try {
      this.fitter.fit();
    } catch {
      return;
    }
  }

  scheduleFit() {
    if (this.disposed || this.suspended || this.fitFrame !== null) return;
    this.fitFrame = window.requestAnimationFrame(() => {
      this.fitFrame = null;
      this.fit();
    });
  }

  focus() {
    this.term.focus();
  }

  setFont(selected: string) {
    if (this.disposed || this.requestedFont === selected) return;
    this.requestedFont = selected;
    void loadTerminalFont(terminalFontSize(), selected).then((family) => {
      if (this.disposed || this.requestedFont !== selected) return;
      this.font = family;
      this.scheduleFit();
    });
  }

  setScale(scale: number) {
    if (scale === this.scale) return;
    this.scale = scale;
    this.fit();
  }

  showElsewhere() {
    if (this.phase === "idle") this.set("elsewhere", "");
  }

  read(selectionOnly: boolean, place: string): TerminalQuote | null {
    return readTerminal(this.term, selectionOnly, place);
  }

  private set(phase: ShellPhase, detail?: string) {
    this.phase = phase;
    if (detail !== undefined) this.detail = detail;
    if (phase === "live" && !this.liveSince) {
      this.liveSince = Date.now();
      this.sendSize(this.term.cols, this.term.rows);
    }
    this.events.changed(this.id);
    if (phase === "live") this.flushWaiting();
    else if (phase !== "starting" && phase !== "connecting") this.dropWaiting();
  }

  private send(data: string) {
    if (this.closing) return;
    if (this.nativeId) {
      void wb.termWrite(this.nativeId, data).catch(() => {});
      return;
    }
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify({ type: "in", data }));
  }

  private sendSize(cols: number, rows: number) {
    if (this.nativeId) {
      const sent = { target: this.nativeId, cols, rows };
      if (this.sentSize?.target === sent.target && this.sentSize.cols === cols && this.sentSize.rows === rows) return;
      this.sentSize = sent;
      void wb.termResize(this.nativeId, cols, rows).catch(() => {
        if (this.sentSize === sent) this.sentSize = null;
      });
      return;
    }
    const socket = this.socket;
    if (socket?.readyState !== WebSocket.OPEN) return;
    if (this.sentSize?.target === socket && this.sentSize.cols === cols && this.sentSize.rows === rows) return;
    socket.send(JSON.stringify({ type: "resize", cols, rows }));
    this.sentSize = { target: socket, cols, rows };
  }

  private pingIfVisible() {
    if (this.disposed || this.closing || typeof document === "undefined") return;
    if (document.visibilityState === "hidden" || !this.host.isConnected || (this.host.clientWidth === 0 && this.host.clientHeight === 0)) return;
    if (this.socket?.readyState === WebSocket.OPEN) this.socket.send(JSON.stringify({ type: "ping" }));
  }

  private startKeepalive() {
    this.stopKeepalive();
    if (typeof window === "undefined" || typeof document === "undefined" || typeof window.setInterval !== "function") return;
    const timer = window.setInterval(() => this.pingIfVisible(), KEEPALIVE_MS);
    if (typeof (timer as unknown as { unref?: () => void })?.unref === "function") (timer as unknown as { unref: () => void }).unref();
    this.keepalive = timer;
    if (typeof document.addEventListener === "function") {
      const onVisibility = () => {
        if (document.visibilityState === "visible") this.pingIfVisible();
      };
      document.addEventListener("visibilitychange", onVisibility);
      this.keepaliveCleanup = () => document.removeEventListener?.("visibilitychange", onVisibility);
    }
  }

  private stopKeepalive() {
    if (this.keepalive !== null) {
      window.clearInterval?.(this.keepalive);
      this.keepalive = null;
    }
    this.keepaliveCleanup?.();
    this.keepaliveCleanup = null;
  }

  private detach() {
    this.stopKeepalive();
    if (this.nativeId) nativeShells.release(this.nativeId, this);
    if (this.pendingNativeId) nativeShells.release(this.pendingNativeId, this);
    this.generation += 1;
    if (this.remoteSessionId && this.socket?.readyState !== WebSocket.OPEN) void worldApi.closeTerminal(this.remoteSessionId).catch(() => {});
    this.socket?.close();
    this.socket = null;
    this.sentSize = null;
    this.remoteSessionId = null;
    this.nativeId = null;
    this.pendingNativeId = null;
    this.shell = null;
  }

  async openLocal(open: LocalOpener, reattach: string | null, device: string | null) {
    if (this.closing) return;
    this.detach();
    const mine = this.generation;
    this.localOpener = open;
    this.pendingNativeId = reattach;
    let lease: NativeAttachLease | null = null;
    if (reattach) lease = await nativeShells.claim(reattach, this);
    if (mine !== this.generation || this.disposed || this.closing) {
      lease?.done();
      return;
    }
    this.device = device;
    this.title = "";
    this.liveSince = 0;
    this.term.reset();
    this.set("starting", "");
    let opening: Promise<WbTerm> | null = null;
    try {
      opening = open(this.term.cols, this.term.rows, reattach, (event) => {
        if (mine !== this.generation) return;
        if (event.type === "data") {
          this.term.write(event.data);
          return;
        }
        if (this.nativeId) nativeShells.release(this.nativeId, this);
        this.nativeId = null;
        this.events.native(this.id, null);
        this.term.writeln(`\r\n\x1b[2m[${closeLabel("shell_exited")}]\x1b[0m`);
        this.set("ended", "shell_exited");
      });
      this.localOpening = opening;
      const info = await opening;
      if (mine !== this.generation) {
        if (this.pendingNativeId !== info.id && (!reattach || reattach !== info.id)) void nativeShells.close(info.id, this, wb.termClose);
        else {
          const owner = nativeShells.holder(info.id);
          if (owner instanceof Shell && !nativeShells.contended(info.id, lease)) owner.restoreLocal(info.id);
        }
        return;
      }
      if (this.protectedCloseNative === info.id) {
        const owner = nativeShells.holder(info.id);
        this.pendingNativeId = null;
        this.set("elsewhere", "");
        if (owner instanceof Shell && !nativeShells.contended(info.id, lease)) owner.restoreLocal(info.id);
        return;
      }
      this.pendingNativeId = null;
      this.nativeId = info.id;
      this.shell = info.shell ?? null;
      const before = nativeShells.confirm(info.id, this, info.id === reattach ? lease ?? undefined : undefined);
      if (before instanceof Shell && before !== this) before.handOver();
      this.events.native(this.id, info.id);
      if (info.exited) {
        nativeShells.release(info.id, this);
        this.nativeId = null;
        this.events.native(this.id, null);
        this.set("ended", "shell_exited");
      } else this.set("live");
    } catch (error) {
      if (mine === this.generation) {
        this.pendingNativeId = null;
        this.set("error", error instanceof Error ? error.message : "could not open a shell");
      }
    } finally {
      if (this.localOpening === opening) this.localOpening = null;
      lease?.done();
    }
  }

  async openRemote(device: string) {
    if (this.closing) return;
    this.detach();
    const mine = this.generation;
    this.device = device;
    this.title = "";
    this.liveSince = 0;
    this.term.reset();
    this.set("starting", "");
    let opening: ReturnType<typeof worldApi.openTerminal> | null = null;
    try {
      opening = worldApi.openTerminal(device, this.term.cols, this.term.rows);
      this.remoteOpening = opening;
      await settleRemoteOpen(
        opening,
        () => mine === this.generation && !this.disposed,
        worldApi.closeTerminal,
        (opened) => {
          this.remoteSessionId = opened.session_id;
          if (this.closing) return;
          const ws = new WebSocket(opened.socket);
          this.socket = ws;
          ws.onopen = () => {
            if (mine !== this.generation) return;
            this.sendSize(this.term.cols, this.term.rows);
            this.startKeepalive();
            this.set("connecting");
          };
          ws.onmessage = (event) => {
            if (mine !== this.generation) return;
            let frame: { type?: string; [key: string]: string | undefined };
            try {
              frame = JSON.parse(String(event.data));
            } catch {
              return;
            }
            switch (frame.type) {
              case "hello":
                this.shell = frame.shell ?? null;
                break;
              case "status":
                this.set(frame.state === "live" ? "live" : "connecting");
                break;
              case "out":
                this.term.write(b64ToBytes(frame.data ?? ""));
                break;
              case "error":
                this.term.writeln(`\x1b[31m${frame.message}\x1b[0m`);
                break;
              case "bye":
                this.term.writeln(`\r\n\x1b[2m[${frame.reason}]\x1b[0m`);
                this.set("ended", frame.reason ?? "");
                break;
              case "closed":
                this.term.writeln(`\r\n\x1b[2m[${closeLabel(frame.reason ?? "")}]\x1b[0m`);
                this.set("ended", frame.reason ?? "");
                break;
            }
          };
          ws.onclose = () => {
            if (mine !== this.generation) return;
            this.stopKeepalive();
            const remoteSessionId = this.remoteSessionId;
            this.remoteSessionId = null;
            if (this.phase === "starting") {
              if (remoteSessionId) void worldApi.closeTerminal(remoteSessionId).catch(() => {});
              this.set("error", this.detail || "could not reach the API socket");
            } else if (this.phase === "live" || this.phase === "connecting") this.set("ended");
          };
          ws.onerror = () => {
            if (mine !== this.generation || (this.phase !== "starting" && this.phase !== "connecting")) return;
            if (this.remoteSessionId && ws.readyState !== WebSocket.OPEN) {
              void worldApi.closeTerminal(this.remoteSessionId).catch(() => {});
              this.remoteSessionId = null;
            }
            this.set("error", this.detail || "could not reach the API socket");
          };
        },
      );
    } catch (error) {
      if (mine === this.generation) {
        if (this.remoteSessionId) void worldApi.closeTerminal(this.remoteSessionId).catch(() => {});
        this.remoteSessionId = null;
        this.set("error", error instanceof Error ? error.message : "could not open a session");
      }
    } finally {
      if (this.remoteOpening === opening) this.remoteOpening = null;
    }
  }

  private restoreLocal(native: string) {
    if (!this.localOpener || this.disposed) return;
    void this.openLocal(this.localOpener, native, this.device);
  }

  private handOver() {
    this.generation += 1;
    if (this.nativeId) nativeShells.release(this.nativeId, this);
    this.nativeId = null;
    this.set("elsewhere", "");
  }

  close(savedNative: string | null = null): Promise<ShellCloseResult> {
    if (this.closing) return this.closing;
    this.dropWaiting();
    this.typing += 1;
    const closing = this.closeCurrent(savedNative)
      .catch((error): ShellCloseResult => {
        this.protectedCloseNative = null;
        return { status: "failed", error: error instanceof Error && error.message ? error.message : "could not close the shell" };
      })
      .finally(() => {
        if (this.closing === closing) this.closing = null;
      });
    this.closing = closing;
    return closing;
  }

  private async closeCurrent(savedNative: string | null): Promise<ShellCloseResult> {
    const nativeAtStart = this.nativeId ?? this.pendingNativeId ?? savedNative;
    const protectedAtStart = !!nativeAtStart && nativeShells.occupied(nativeAtStart, this);
    this.protectedCloseNative = protectedAtStart ? nativeAtStart : null;
    let openedNative: WbTerm | null = null;
    let openedRemote: Awaited<ReturnType<typeof worldApi.openTerminal>> | null = null;
    try {
      if (this.localOpening) openedNative = await this.localOpening;
    } catch {
      openedNative = null;
    }
    try {
      if (this.remoteOpening) openedRemote = await this.remoteOpening;
    } catch {
      openedRemote = null;
    }
    const native = this.nativeId ?? openedNative?.id ?? this.pendingNativeId ?? savedNative;
    const protectedNative = protectedAtStart && native === nativeAtStart;
    const nativeResult = native && !protectedNative ? await nativeShells.close(native, this, wb.termClose) : protectedNative && native ? { id: native, status: "protected" as const } : null;
    const remote = this.remoteSessionId ?? openedRemote?.session_id ?? null;
    let remoteError: string | null = null;
    if (remote) {
      try {
        await worldApi.closeTerminal(remote);
      } catch (error) {
        remoteError = error instanceof Error && error.message ? error.message : "could not close the remote shell";
      }
    }
    const failed = nativeResult?.status === "failed" || remoteError !== null;
    const error = nativeResult?.status === "failed" ? nativeResult.error || "could not close the shell" : remoteError;
    if (failed) {
      this.protectedCloseNative = null;
      return { status: "failed", error: error ?? "could not close the shell" };
    }
    if (nativeResult?.status === "closed") this.events.native(this.id, null);
    this.remoteSessionId = null;
    this.detach();
    this.set("idle", "");
    this.protectedCloseNative = null;
    return { status: nativeResult?.status === "protected" ? "protected" : "closed" };
  }

  private flushWaiting() {
    const queued = this.waiting;
    if (!queued) return;
    this.waiting = null;
    if (queued.generation !== this.generation) return queued.done(null);
    void this.typeNow(queued.command).then(queued.done);
  }

  private dropWaiting() {
    const queued = this.waiting;
    this.waiting = null;
    queued?.done(null);
  }

  type(command: string): Promise<Typed | null> {
    if (this.closing) return Promise.resolve(null);
    this.dropWaiting();
    if (this.phase === "live") return this.typeNow(command);
    return new Promise((done) => {
      this.waiting = { command, generation: this.generation, done };
    });
  }

  ranOutput(waitMs = RUN_WAIT_MS): Promise<string | null> {
    const term = this.term;
    const buffer = () => term.buffer.active;
    let from = -1;
    let quietTimer: number | undefined;
    let capTimer: number | undefined;
    return new Promise((resolve) => {
      const cleanup = () => {
        window.clearTimeout(quietTimer);
        window.clearTimeout(capTimer);
        window.clearTimeout(enterTimer);
        typed.dispose();
        parsed.dispose();
      };
      const finish = () => {
        cleanup();
        if (from < 0 || this.disposed) return resolve(null);
        const b = buffer();
        const last = b.baseY + b.cursorY;
        const lines: string[] = [];
        for (let y = from; y <= last; y++) lines.push(b.getLine(y)?.translateToString(true) ?? "");
        const lastWasBlank = lines.length > 1 && !lines[lines.length - 1].trim();
        while (lines.length > 1 && !lines[lines.length - 1].trim()) lines.pop();
        if (!lastWasBlank && lines.length > 1) lines.pop();
        const text = lines.join("\n").trim();
        resolve(text ? text.slice(-RUN_OUTPUT_CHARS) : null);
      };
      const enterTimer = window.setTimeout(finish, waitMs);
      const settle = () => {
        window.clearTimeout(quietTimer);
        quietTimer = window.setTimeout(finish, RUN_QUIET_MS);
      };
      const typed = term.onData((data) => {
        if (from >= 0 || !/[\r\n]/.test(data)) return;
        const b = buffer();
        from = b.baseY + b.cursorY;
        window.clearTimeout(enterTimer);
        capTimer = window.setTimeout(finish, RUN_CAP_MS);
        settle();
      });
      const parsed = term.onWriteParsed(() => {
        if (from >= 0) settle();
      });
    });
  }

  private typeNow(command: string): Promise<Typed> {
    const mine = this.generation;
    const turn = (this.typing += 1);
    return typeCommand(this.term, (data) => this.send(data), command, {
      liveSince: this.liveSince,
      alive: () => !this.disposed && !this.closing && this.generation === mine && this.typing === turn && this.phase === "live",
    });
  }

  dispose() {
    if (this.disposed) return;
    this.destroy();
  }

  private destroy() {
    if (this.disposed) return;
    this.dropWaiting();
    this.disposed = true;
    this.detach();
    for (const clean of this.cleanups) clean();
    this.term.dispose();
    this.host.remove();
  }
}

interface ShellPoolEntry {
  shells: Map<string, Shell>;
  owners: number;
  disposeTimer: number | null;
}

const shellPools = new Map<string, ShellPoolEntry>();

export function peekShellPool(key: string): Map<string, Shell> {
  let entry = shellPools.get(key);
  if (!entry) {
    entry = { shells: new Map(), owners: 0, disposeTimer: null };
    shellPools.set(key, entry);
  }
  return entry.shells;
}

export function acquireShellPool(key: string): Map<string, Shell> {
  let entry = shellPools.get(key);
  if (!entry) {
    entry = { shells: new Map(), owners: 0, disposeTimer: null };
    shellPools.set(key, entry);
  }
  if (entry.disposeTimer !== null) {
    window.clearTimeout(entry.disposeTimer);
    entry.disposeTimer = null;
  }
  entry.owners += 1;
  for (const shell of entry.shells.values()) shell.setSuspended(false);
  return entry.shells;
}

export function releaseShellPool(key: string, keepAlive: boolean): void {
  const entry = shellPools.get(key);
  if (!entry) return;
  entry.owners = Math.max(0, entry.owners - 1);
  if (entry.owners > 0) return;
  for (const shell of entry.shells.values()) shell.setSuspended(true);
  if (keepAlive) return;
  if (entry.disposeTimer !== null) window.clearTimeout(entry.disposeTimer);
  entry.disposeTimer = window.setTimeout(() => {
    entry.disposeTimer = null;
    if (entry.owners > 0) return;
    for (const shell of entry.shells.values()) shell.dispose();
    entry.shells.clear();
    if (shellPools.get(key) === entry) shellPools.delete(key);
  }, 0);
}

export function disposeShellPool(key: string): void {
  const entry = shellPools.get(key);
  if (!entry) return;
  if (entry.disposeTimer !== null) {
    window.clearTimeout(entry.disposeTimer);
    entry.disposeTimer = null;
  }
  for (const shell of entry.shells.values()) shell.dispose();
  entry.shells.clear();
  shellPools.delete(key);
}
