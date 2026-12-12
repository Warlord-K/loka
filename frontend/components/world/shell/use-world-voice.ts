"use client";

import { useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { CALL_ABOUT_EVENT, readAbout } from "@/lib/canvas-quote";
import { callReducer, isCallOf, NO_CALL } from "@/lib/call-state";
import { escapeTaken, takeEscape } from "@/lib/escape";
import { PRACTICE_VOICE } from "@/lib/practice";
import type { WorldAgent } from "@/lib/world";
import type { Target } from "../engine";
import type { Toast } from "../hud";
import { primeLiveAudio } from "../live-voice";
import { speech } from "../speech";
import { engineChoice } from "../voice-mode";
import { useHoldToTalk, useSpeechStatus } from "../voice-ui";
import type { NavigationRequest } from "./types";
export interface WorldVoiceDeps {
  agents: WorldAgent[];
  allAgents: WorldAgent[];
  assistant: WorldAgent | null;
  mainId: string | null;
  dialog: Target | null;
  focus: Target | null;
  quick: { agentId?: string; sessionId?: string } | false;
  inside: boolean;
  canWrite: boolean;
  otherMenu: boolean;
  cancelPendingNavigation: () => NavigationRequest;
  onInjectVoiceToAgent: (agentId: string, text: string, request: NavigationRequest) => void;
  onOpenVoiceDialog: (agentId: string, request: NavigationRequest) => void;
  onRestoreCall: (agentId: string, quickId: string | null, callSlot: HTMLElement | null) => void;
  pushToast: (toast: Toast) => void;
}

export function useWorldVoice(deps: WorldVoiceDeps) {
  const {
    agents,
    allAgents,
    assistant,
    mainId,
    dialog,
    focus,
    quick,
    inside,
    canWrite,
    otherMenu,
    cancelPendingNavigation,
    onInjectVoiceToAgent,
    onOpenVoiceDialog,
    onRestoreCall,
    pushToast,
  } = deps;

  const [call, callDispatch] = useReducer(callReducer, NO_CALL);
  const voiceAgentId = call.agentId;
  const [callSlot, setCallSlot] = useState<HTMLElement | null>(null);
  const [callPill, setCallPill] = useState(false);
  const onCallSlot = useCallback((el: HTMLElement, on: boolean) => setCallSlot((cur) => (on ? el : cur === el ? null : cur)), []);
  const inCallRef = useRef(false);
  inCallRef.current = voiceAgentId !== null;
  const talkPressedAt = useRef(0);
  const talkNavigation = useRef<NavigationRequest | null>(null);
  const [injected, setInjected] = useState<{ text: string; nonce: number; agentId: string } | null>(null);

  const talkTarget = (): WorldAgent | null => {
    const open = dialog?.kind === "resident" ? allAgents.find((a) => a.id === dialog.id) : null;
    const near = focus?.kind === "resident" ? agents.find((a) => a.id === focus.id) : null;
    return open ?? near ?? assistant;
  };

  const talk = useHoldToTalk((text) => {
    if (!window.dispatchEvent(new CustomEvent(PRACTICE_VOICE, { detail: { text }, cancelable: true }))) return;
    const target = talkTarget();
    if (!target) {
      pushToast({ id: Date.now(), text: "Select an agent first" });
      return;
    }
    speech().warm("tts");
    const request = talkNavigation.current ?? cancelPendingNavigation();
    talkNavigation.current = null;
    onInjectVoiceToAgent(target.id, text, request);
    setInjected({ text, nonce: Date.now(), agentId: target.id });
  });

  const voiceAgent = voiceAgentId ? agents.find((a) => a.id === voiceAgentId) ?? null : null;
  const minimiseCall = useCallback(() => callDispatch({ type: "minimise" }), []);
  const hangUpCall = useCallback(() => callDispatch({ type: "hang_up" }), []);

  const openQuickCall = (agentId: string, quickId: string) => {
    if (isCallOf(call, agentId, quickId)) {
      callDispatch({ type: "restore" });
      return;
    }
    primeLiveAudio();
    callDispatch({ type: "start", agentId, quickId });
  };

  useEffect(() => {
    if (call.quickId && !call.minimised && quick === false) hangUpCall();
  }, [call.quickId, call.minimised, quick, hangUpCall]);

  const restoreCall = () => {
    const id = call.agentId;
    if (!id) return;
    callDispatch({ type: "restore" });
    onRestoreCall(id, call.quickId, callSlot);
  };

  const openVoice = (id?: string, inChat = false) => {
    if (call.agentId && (!id || isCallOf(call, id, null))) {
      if (!inChat) restoreCall();
      else callDispatch({ type: "restore" });
      return;
    }
    const target = id ? agents.find((a) => a.id === id) ?? null : talkTarget();
    if (!target) {
      pushToast({ id: Date.now(), text: "Select an agent first" });
      return;
    }
    if (engineChoice() === "live") primeLiveAudio();
    callDispatch({ type: "start", agentId: target.id });
    if (!inChat) {
      const navigation = cancelPendingNavigation();
      onOpenVoiceDialog(target.id, navigation);
    }
  };

  const callAboutRef = useRef<(about: string) => void>(() => {});
  callAboutRef.current = (about) => {
    if (!mainId) {
      pushToast({ id: Date.now(), text: "Set up main agent first" });
      return;
    }
    const name = agents.find((a) => a.id === mainId)?.name ?? "your main agent";
    if (isCallOf(call, mainId, null)) {
      callDispatch({ type: "restore" });
      if (call.about !== about) pushToast({ id: Date.now(), text: `Already on a call with ${name}` });
      return;
    }
    const live = engineChoice() === "live";
    if (live) primeLiveAudio();
    callDispatch({ type: "start", agentId: mainId, about });
    if (!live) pushToast({ id: Date.now(), text: "Switch to Live to share view" });
  };

  useEffect(() => {
    const onCall = (e: Event) => {
      const about = readAbout((e as CustomEvent<unknown>).detail);
      if (about) callAboutRef.current(about);
    };
    window.addEventListener(CALL_ABOUT_EVENT, onCall);
    return () => window.removeEventListener(CALL_ABOUT_EVENT, onCall);
  }, []);

  const talkRef = useRef(talk);
  talkRef.current = talk;
  useEffect(() => {
    if (talk.error) pushToast({ id: Date.now(), text: talk.error ?? "" });
  }, [talk.error]);

  useEffect(() => {
    const typing = (el: EventTarget | null) => {
      const t = el as HTMLElement | null;
      return Boolean(t && (t.tagName === "INPUT" || t.tagName === "TEXTAREA" || t.isContentEditable));
    };
    const down = (e: KeyboardEvent) => {
      if (e.key === "Escape" && talkRef.current.state !== "idle" && !escapeTaken(e)) {
        takeEscape(e);
        talkRef.current.cancel();
        return;
      }
      if (e.key.toLowerCase() !== "v" || e.altKey || e.metaKey || e.ctrlKey || e.repeat || typing(e.target) || !inside || !canWrite || otherMenu) return;
      e.preventDefault();
      talkNavigation.current = cancelPendingNavigation();
      talkRef.current.start();
    };
    const up = (e: KeyboardEvent) => {
      if (e.key.toLowerCase() !== "v") return;
      void talkRef.current.stop();
    };
    window.addEventListener("keydown", down, true);
    window.addEventListener("keyup", up);
    return () => {
      window.removeEventListener("keydown", down, true);
      window.removeEventListener("keyup", up);
    };
  }, [inside, canWrite, otherMenu, cancelPendingNavigation]);

  const speechStatus = useSpeechStatus();

  return useMemo(
    () => ({
      call,
      callDispatch,
      voiceAgentId,
      voiceAgent,
      callSlot,
      onCallSlot,
      callPill,
      setCallPill,
      inCallRef,
      talkPressedAt,
      talkNavigation,
      injected,
      setInjected,
      talk,
      speechStatus,
      minimiseCall,
      hangUpCall,
      openQuickCall,
      restoreCall,
      openVoice,
    }),
    [
      call,
      voiceAgentId,
      voiceAgent,
      callSlot,
      onCallSlot,
      callPill,
      injected,
      talk,
      speechStatus,
      minimiseCall,
      hangUpCall,
      openQuickCall,
      restoreCall,
      openVoice,
    ],
  );
}

export type WorldVoice = ReturnType<typeof useWorldVoice>;
