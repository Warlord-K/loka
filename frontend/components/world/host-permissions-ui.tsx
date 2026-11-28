"use client";

import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { FolderOpen, Terminal, Trash } from "@phosphor-icons/react";
import { qk } from "@/lib/query-keys";
import { cn } from "@/lib/utils";
import { worldApi, type HostPermission, type WorldAgent } from "@/lib/world";
import type { Team } from "@/lib/teams";
import { WSelect } from "./controls";
import { EmptyState, InfoNote } from "./settings-shell";
import { BTN_PRIMARY_SM, INPUT } from "./styles";

const EVERYONE = "all";

function quoted(words: string[]) {
  return words.map((word) => (/\s/.test(word) ? `"${word}"` : word)).join(" ");
}

export function HostPermissionsPanel({ ownerId, agents, teams }: { ownerId: string; agents: WorldAgent[]; teams: Team[] }) {
  const queryClient = useQueryClient();
  const query = useQuery({ queryKey: qk.hostPermissions(ownerId), queryFn: () => worldApi.hostPermissions() });
  const [kind, setKind] = useState<"command" | "path">("command");
  const [value, setValue] = useState("");
  const [scope, setScope] = useState(EVERYONE);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const permissions = query.data?.permissions ?? [];
  const refresh = () => queryClient.invalidateQueries({ queryKey: qk.hostPermissions(ownerId) });
  const nameOf = (id: string) => agents.find((a) => a.id === id)?.name ?? teams.find((t) => t.id === id)?.name ?? "a removed one";
  const whoOf = (p: HostPermission) => {
    const who = [...p.agent_ids, ...p.team_ids].map(nameOf);
    const where = p.github_repos.map((repo) => `in ${repo}`);
    const once = p.task_id ? ["one quest, once"] : [];
    const all = [...who, ...where, ...once];
    return all.length ? all.join(", ") : "Every agent";
  };

  const add = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!value.trim()) return;
    setBusy(true);
    setError(null);
    const team = teams.find((t) => `team:${t.id}` === scope);
    try {
      await worldApi.addHostPermission({
        ...(kind === "command" ? { command: value.trim() } : { folder: value.trim() }),
        agent_ids: scope !== EVERYONE && !team ? [scope] : [],
        team_ids: team ? [team.id] : [],
      });
      setValue("");
      await refresh();
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : "Could not add that permission.");
    } finally {
      setBusy(false);
    }
  };

  const remove = async (id: string) => {
    setBusy(true);
    setError(null);
    try {
      await worldApi.deleteHostPermission(id);
      await refresh();
    } catch {
      setError("Could not remove that permission.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <form onSubmit={add} className="flex flex-wrap items-center gap-2 rounded-xl border-2 border-w-line bg-w-card/70 p-3">
        <WSelect
          size="sm"
          className="w-32"
          ariaLabel="Permission kind"
          value={kind}
          onChange={(next) => setKind(next as "command" | "path")}
          options={[
            { value: "command", label: "Command" },
            { value: "path", label: "Folder" },
          ]}
        />
        <input
          className={cn(INPUT, "min-w-40 flex-1 font-mono text-w-sm")}
          aria-label={kind === "command" ? "Command" : "Folder"}
          placeholder={kind === "command" ? "docker compose" : "~/Research/out"}
          autoComplete="off"
          spellCheck={false}
          maxLength={500}
          value={value}
          onChange={(event) => setValue(event.target.value)}
        />
        <WSelect
          size="sm"
          className="w-44"
          ariaLabel="Who it is for"
          value={scope}
          onChange={setScope}
          options={[
            { value: EVERYONE, label: "All your agents" },
            ...agents.map((agent) => ({ value: agent.id, label: agent.name })),
            ...teams.map((team) => ({ value: `team:${team.id}`, label: `Team ${team.name}` })),
          ]}
        />
        <button type="submit" disabled={busy || !value.trim()} className={BTN_PRIMARY_SM}>
          Allow
        </button>
      </form>
      {permissions.length === 0 && query.isSuccess && (
        <EmptyState icon={Terminal} title="Nothing allowed outside the sandbox" description="When a quest needs Docker or a folder outside its own, it asks you with a card. What you allow for good shows up here." />
      )}
      {permissions.length > 0 && (
        <ul className="flex flex-col gap-1.5 rounded-xl border-2 border-w-line bg-w-card/70 p-3">
          {permissions.map((p) => (
            <li key={p.id} className="flex items-center gap-2 text-w-xs">
              {p.kind === "path" ? <FolderOpen size={14} weight="duotone" className="shrink-0 text-w-muted" /> : <Terminal size={14} weight="duotone" className="shrink-0 text-w-muted" />}
              <span className="min-w-0 flex-1 truncate font-mono">{p.kind === "path" ? p.path : `${quoted(p.words)} ...`}</span>
              <span className="truncate text-w-2xs text-w-muted">{whoOf(p)}</span>
              <button type="button" disabled={busy} onClick={() => void remove(p.id)} title="Remove this permission" aria-label="Remove this permission" className="text-w-muted hover:text-w-strong">
                <Trash size={13} weight="bold" />
              </button>
            </li>
          ))}
        </ul>
      )}
      <InfoNote>Allowed commands run on your Mac outside the sandbox for Claude quests, as plain programs with any arguments, never through a shell. Allowing a program trusts it with your Mac, since tools like git, make, npm and docker can run code from the project. Containers may only mount the quest folder, its temp folder or the agent&apos;s outputs folder, and Docker commands beyond everyday ones like run, ps and logs need a permission that names them, like docker compose. Folders become writable for every CLI from the quest&apos;s next run. Every agent also has its own outputs folder in ~/Loka/outputs that is never cleaned up.</InfoNote>
      {error && <p role="alert" className="text-w-xs text-w-danger">{error}</p>}
    </div>
  );
}
