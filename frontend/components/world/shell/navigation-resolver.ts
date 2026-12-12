"use client";

import type { RefObject } from "react";
import {
  resolveExactDestination,
  resolveMessageJump,
} from "@/lib/exact-world-navigation";
import { navigationCollections, navigationDetails } from "@/lib/navigation-details";
import { reportCollection } from "@/lib/reports";
import type { Team } from "@/lib/teams";
import { worldApi, type WorldAgent } from "@/lib/world";
import type { Me } from "../hud";
import { loadQuestRoom, loadReports } from "../lazy";
import { HEARTH } from "../world";
import type { NavigationRequest, NavigationTarget, ResolvedNavigation } from "./types";

export interface ResolveNavigationDeps {
  meRef: RefObject<Me | null>;
  agentsRef: RefObject<WorldAgent[]>;
  allAgentsRef: RefObject<WorldAgent[]>;
  activeTeams: RefObject<Team[]>;
  teamAccess: RefObject<number>;
  teamListTrusted: RefObject<boolean>;
  rejectedTeam: RefObject<{ id: string; denied: boolean } | null>;
  storeAgent: (agent: WorldAgent) => void;
  refreshSnapshot: () => Promise<WorldAgent[] | null>;
  reloadMe: () => Promise<void>;
}

export async function resolveNavigationTarget(
  target: NavigationTarget,
  request: NavigationRequest,
  details: Parameters<typeof navigationDetails.agent>[0],
  deps: ResolveNavigationDeps,
): Promise<ResolvedNavigation | null> {
  const {
    meRef,
    agentsRef,
    allAgentsRef,
    activeTeams,
    teamAccess,
    teamListTrusted,
    rejectedTeam,
    storeAgent,
    refreshSnapshot,
    reloadMe,
  } = deps;

  const exact = async <T,>(read: Promise<T | undefined>): Promise<T> => {
    const value = await read;
    if (value === undefined) throw new Error("stale");
    return value;
  };

  if (target.kind === "surface") return target;
  if (target.kind === "academy") return target;
  if (target.kind === "team") {
    const viewer = meRef.current?.id;
    const access = teamAccess.current;
    const wanted = target.id.toLowerCase();
    const loadedTeam = teamListTrusted.current
      ? activeTeams.current.find(
          (item) =>
            item.id === wanted &&
            (item.owner_user_id === viewer || item.members.some((member) => member.member_kind === "user" && member.member_id === viewer)),
        )
      : null;
    const team = loadedTeam ?? (await exact(navigationDetails.team(details, wanted)));
    if (access !== teamAccess.current) return null;
    rejectedTeam.current = null;
    return { kind: "team", id: team.id, team, teamAccess: access };
  }
  if (target.kind === "list") {
    const item = target.item ?? (await exact(navigationDetails.item(details, target.id)));
    if (item.kind !== "list" && item.kind !== "timer") throw new Error("unavailable");
    return { kind: "list", id: item.id, item };
  }
  if (target.kind === "place" || target.kind === "region") {
    const destination = await resolveExactDestination(
      target,
      {
        team: (id) => exact(navigationDetails.team(details, id)),
        item: (id) => exact(navigationDetails.item(details, id)),
        region: (id) => exact(navigationDetails.region(details, id)),
        home: HEARTH,
      },
      request.current,
    );
    return destination ?? null;
  }
  if (target.kind === "assistant") {
    const main = meRef.current?.main_agent_id;
    const loadedAgent = main ? agentsRef.current.find((item) => item.id === main) : null;
    const agent = loadedAgent ?? (await worldApi.ensureAssistant());
    if (!loadedAgent) {
      storeAgent(agent);
      void refreshSnapshot();
      void reloadMe();
    }
    if (!request.current()) return null;
    return { kind: "agent", id: agent.id, agent };
  }
  if (target.kind === "agent") {
    const wanted = target.id.toLowerCase();
    const cached = allAgentsRef.current.find((item) => item.id === wanted || item.slug.toLowerCase() === wanted);
    const fetched =
      !target.agent && !cached && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(wanted)
        ? await exact(navigationDetails.agent(details, wanted))
        : undefined;
    const agent = target.agent ?? cached ?? fetched;
    if (!agent) throw new Error("unavailable");
    return { kind: "agent", id: agent.id, agent: fetched, tab: target.tab };
  }
  if (target.kind === "quest") {
    void loadQuestRoom().catch(() => undefined);
    if (target.loaded) return target;
    const page = await exact(navigationDetails.quest(details, target.id, undefined, undefined, target.item ?? undefined));
    return { kind: "quest", id: page.task.id, agentId: page.task.assigned_agent_id, page, item: target.item };
  }
  if (target.kind === "report" || target.kind === "canvas") {
    void loadReports().catch(() => undefined);
    const id = target.title ? (await exact(navigationDetails.reportFind(details, target.title))).id : target.id;
    if (!request.current()) return null;
    if (!id) return { ...target, id, collection: target.collection ?? "reports" };
    if (target.detail) {
      const kind = target.detail.report.kind === "canvas" ? "canvas" : "report";
      return { ...target, kind, id, collection: reportCollection(target.detail.report) };
    }
    if (target.loaded) return { ...target, id, collection: target.collection ?? (target.kind === "canvas" ? "workspaces" : "reports") };
    const detail = await exact(navigationDetails.report(details, id));
    if (!request.current()) return null;
    const kind = detail.report.kind === "canvas" ? "canvas" : "report";
    return { kind, id: detail.report.id, item: target.item, detail, workspace: target.workspace, collection: reportCollection(detail.report) };
  }
  if (target.kind === "practice") {
    const attempt = await exact(navigationDetails.practiceAttempt(details, target.id));
    if (!request.current()) return null;
    return { kind: "practice", reportId: attempt.report_id, attemptId: attempt.id };
  }
  if (target.kind === "todo") {
    const todo = target.todo ?? (await exact(navigationDetails.todo(details, target.id)));
    if (!request.current()) return null;
    return { kind: "todo", id: todo.id, todo };
  }
  if (target.kind === "person") throw new Error("unavailable");
  if (target.kind === "channel") {
    if (target.loaded) return target;
    let id = target.id;
    if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
      const channels = await exact(navigationCollections.channels(details));
      if (!request.current()) return null;
      const summary = channels.find((item) => item.name.toLowerCase() === id.toLowerCase());
      if (!summary) throw new Error("unavailable");
      id = summary.id;
    }
    const detail = await exact(navigationDetails.channel(details, id));
    return { kind: "channel", id: detail.id, detail };
  }
  if (target.kind === "chat-person") {
    const channel = await worldApi.openDm(target.id);
    return { kind: "channel", id: channel.id };
  }
  if (target.kind === "chat-agent") {
    const agent = agentsRef.current.find((item) => item.id === target.id);
    if (!agent) throw new Error("unavailable");
    return target;
  }
  if (target.kind === "message") {
    const link = await exact(navigationDetails.message(details, target.ref));
    if (!request.current()) return null;
    if (!link) throw new Error("unavailable");
    if (link.task_id) {
      void loadQuestRoom().catch(() => undefined);
      const page = await exact(navigationDetails.quest(details, link.task_id, undefined, undefined, link.ref));
      return { kind: "quest", id: page.room.task_id ?? page.task.id, agentId: page.task.assigned_agent_id, page, item: link.ref };
    }
    const messageId = link.kind === "channel" ? Number(/^ch(\d+)$/.exec(link.ref)?.[1]) : NaN;
    if (link.channel_id && Number.isSafeInteger(messageId)) {
      const jump = await resolveMessageJump(link.channel_id, messageId, (id, root) => exact(navigationDetails.channelReplies(details, id, root)));
      return { kind: "message", link, ...jump };
    } else if (link.agent_id) {
      const jump = await resolveMessageJump(link.agent_id, link.ref, (id, root) => exact(navigationDetails.messageReplies(details, id, root)));
      return { kind: "message", link, agentMessage: jump.message, agentThread: jump.thread };
    }
    return null;
  }
  return null;
}
