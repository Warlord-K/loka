import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { notFound } from "next/navigation";
import { BookOpen, CalendarDots, Eye, Key, Package, Plugs, Robot, Scroll, ShieldCheck, UsersFour } from "@phosphor-icons/react/dist/ssr";
import { KitPreviewClient } from "@/components/kits/kit-preview-client";
import { loadPublicKit } from "@/lib/kits";

type Props = { params: Promise<{ token: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const kit = await loadPublicKit((await params).token);
  if (!kit) return { title: "Setup not found", robots: { index: false, follow: false } };
  const description = kit.summary || `A shareable ${kit.kind} setup for Loka${kit.author ? ` by ${kit.author}` : ""}.`;
  return {
    title: `${kit.title} - Loka Setup`,
    description,
    robots: { index: false, follow: false },
    openGraph: { title: kit.title, description, type: "website" },
  };
}

function summarizeMcp(def: Record<string, unknown>): string {
  if (typeof def.url === "string" && def.url) return def.url;
  const cmd = typeof def.command === "string" ? def.command : "";
  const args = Array.isArray(def.args) ? def.args.filter((x): x is string => typeof x === "string").join(" ") : "";
  return `${cmd} ${args}`.trim() || "Configured MCP server";
}

function scheduleKindLabel(kind: string): string {
  if (kind === "http") return "HTTP check";
  if (kind === "tool") return "Tool check";
  if (kind === "script") return "Script check";
  if (kind === "heartbeat") return "Heartbeat";
  return "Routine";
}

function scheduleActionDetail(s: { kind: string; script?: Record<string, unknown> | null; check_config?: Record<string, unknown> | null }): string | null {
  if (s.kind === "script") {
    const cmd = typeof s.script?.command === "string" ? s.script.command.trim() : "";
    const cwd = typeof s.script?.cwd === "string" ? s.script.cwd.trim() : "";
    if (!cmd) return null;
    return cwd ? `${cmd} (in ${cwd})` : cmd;
  }
  if (s.kind === "http") {
    const method = typeof s.check_config?.method === "string" && s.check_config.method.trim() ? s.check_config.method.trim().toUpperCase() : "GET";
    const url = typeof s.check_config?.url === "string" ? s.check_config.url.trim() : "";
    return url ? `${method} ${url}` : null;
  }
  if (s.kind === "tool") {
    const toolName = typeof s.check_config?.tool_name === "string" ? s.check_config.tool_name.trim() : "";
    const server = typeof s.check_config?.mcp_server === "string" ? s.check_config.mcp_server.trim() : "";
    if (!toolName) return null;
    return server ? `${server}.${toolName}` : toolName;
  }
  return null;
}

async function canonicalShareUrl(token: string): Promise<string> {
  const configured = process.env.WORLD_APP_URL?.trim().replace(/\/+$/, "");
  if (configured) return `${configured}/kit/${token}`;
  const hdrs = await headers();
  const host = (hdrs.get("x-forwarded-host") || hdrs.get("host") || "").split(",")[0]?.trim();
  if (host) {
    const proto = (hdrs.get("x-forwarded-proto") || (host.startsWith("localhost") || host.startsWith("127.0.0.1") ? "http" : "https")).split(",")[0]?.trim();
    return `${proto}://${host}/kit/${token}`;
  }
  return `https://loka.ygpt.dev/kit/${token}`;
}

export default async function SharedKitPage({ params }: Props) {
  const { token } = await params;
  const kit = await loadPublicKit(token);
  if (!kit) notFound();

  const shareUrl = await canonicalShareUrl(kit.token);
  const signedIn = true;
  const updated = new Date(kit.updated_at).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });
  const secretNeeds = kit.needs.filter((n) => n.kind === "secret");
  const untrustedCommands = kit.stdio_commands.filter((c) => c.needs_trust);
  const scheduleActions = kit.schedule_actions ?? [];
  return (
    <main className="flex min-h-dvh flex-col bg-w-paper text-w-text">
      <div className="mx-auto w-full max-w-4xl flex-1 space-y-6 px-6 pb-20 pt-12">
        <header className="space-y-3 border-b-2 border-w-line pb-6">
          <div className="flex flex-wrap items-center gap-2 text-w-xs font-semibold text-w-muted">
            <Package size={15} weight="duotone" className="text-w-link" />
            <span>{kit.kind === "team" ? "Team setup" : kit.kind === "skill" ? "Skill setup" : "Agent setup"}</span>
            <span>·</span>
            <span>v{kit.version}</span>
            {kit.author && (
              <>
                <span>·</span>
                <span>Shared by {kit.author}</span>
              </>
            )}
            <span>·</span>
            <span>Updated {updated}</span>
            {kit.install_count > 0 && (
              <>
                <span>·</span>
                <span>
                  {kit.install_count} {kit.install_count === 1 ? "install" : "installs"}
                </span>
              </>
            )}
          </div>
          <h1 className="text-[2rem] font-bold leading-tight tracking-[-0.02em] text-w-strong">{kit.title}</h1>
          {kit.summary && <p className="max-w-[68ch] text-w-base leading-relaxed text-w-text2">{kit.summary}</p>}
        </header>
        <KitPreviewClient
          kit={kit}
          signedIn={signedIn}
          shareUrl={shareUrl}
          untrustedCommands={untrustedCommands}
          scheduleActions={scheduleActions}
        />
        {(kit.manifest.agents.length > 0 || kit.manifest.team || secretNeeds.length > 0) && (
        <div className="grid gap-4 md:grid-cols-2">
          {kit.manifest.agents.length > 0 && (
          <section className="rounded-xl border-2 border-w-line bg-w-card/70 p-4">
            <h2 className="flex items-center gap-2 text-w-sm font-semibold text-w-strong">
              <Robot size={16} weight="duotone" className="text-w-link" />
              Agents ({kit.manifest.agents.length})
            </h2>
            <ul className="mt-3 space-y-3">
              {kit.manifest.agents.map((agent) => (
                <li key={agent.id} className="rounded-lg border border-w-line bg-w-paper p-3">
                  <div className="flex items-baseline justify-between gap-2">
                    <span className="text-w-sm font-semibold text-w-strong">{agent.name}</span>
                    <span className="font-mono text-w-2xs text-w-muted">
                      @{agent.slug} · {agent.model ? `${agent.cli}/${agent.model}` : agent.cli}
                    </span>
                  </div>
                  {agent.expertise && <p className="mt-1 text-w-xs text-w-text2">{agent.expertise}</p>}
                  {(agent.persona || agent.system_prompt_addendum) && (
                    <p className="mt-1.5 line-clamp-3 text-w-xs leading-relaxed text-w-muted">{agent.persona || agent.system_prompt_addendum}</p>
                  )}
                </li>
              ))}
            </ul>
          </section>
          )}
          <section className="space-y-4">
            {kit.manifest.team && (
              <div className="rounded-xl border-2 border-w-line bg-w-card/70 p-4">
                <h2 className="flex items-center gap-2 text-w-sm font-semibold text-w-strong">
                  <UsersFour size={16} weight="duotone" className="text-w-link" />
                  Team structure
                </h2>
                <p className="mt-2 text-w-sm font-semibold text-w-strong">{kit.manifest.team.name}</p>
                {kit.manifest.team.channel_name && (
                  <p className="mt-0.5 font-mono text-w-xs text-w-muted">#{kit.manifest.team.channel_name}</p>
                )}
                {kit.manifest.team.purpose && <p className="mt-2 text-w-xs leading-relaxed text-w-text2">{kit.manifest.team.purpose}</p>}
                {kit.manifest.team.rules && <p className="mt-2 text-w-xs leading-relaxed text-w-muted">{kit.manifest.team.rules}</p>}
              </div>
            )}

            <div className="rounded-xl border-2 border-w-line bg-w-card/70 p-4">
              <h2 className="flex items-center gap-2 text-w-sm font-semibold text-w-strong">
                <ShieldCheck size={16} weight="duotone" className="text-w-ok" />
                Privacy and safety
              </h2>
              <ul className="mt-2 space-y-1.5 text-w-xs leading-relaxed text-w-text2">
                <li>Snapshot frozen at publish time so later edits by the author never change what you install.</li>
                <li>Never includes chats, notes, memories, pages, tasks, to-dos, budgets or secret values.</li>
                <li>Installed agents start private in read-only approval mode with no elevated permissions.</li>
              </ul>
            </div>

            {secretNeeds.length > 0 && (
              <div className="rounded-xl border-2 border-w-line bg-w-card/70 p-4">
                <h2 className="flex items-center gap-2 text-w-sm font-semibold text-w-strong">
                  <Key size={16} weight="duotone" className="text-w-warn" />
                  Required keys ({secretNeeds.length})
                </h2>
                <ul className="mt-2 space-y-1.5 text-w-xs">
                  {secretNeeds.map((need) => (
                    <li key={need.name} className="rounded-md border border-w-line bg-w-paper px-2.5 py-1.5">
                      <span className="font-mono font-semibold text-w-strong">{need.name}</span>
                      <span className="ml-2 text-w-muted">{need.detail}</span>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </section>
        </div>
        )}
        {(kit.manifest.skills.length > 0 || kit.manifest.mcp_servers.length > 0) && (
          <div className="grid gap-4 md:grid-cols-2">
            {kit.manifest.skills.length > 0 && (
              <section className="rounded-xl border-2 border-w-line bg-w-card/70 p-4">
                <h2 className="flex items-center gap-2 text-w-sm font-semibold text-w-strong">
                  <BookOpen size={16} weight="duotone" className="text-w-link" />
                  Skills ({kit.manifest.skills.length})
                </h2>
                <ul className="mt-3 space-y-2">
                  {kit.manifest.skills.map((skill) => (
                    <li key={skill.id} className="rounded-lg border border-w-line bg-w-paper p-3">
                      <p className="text-w-sm font-semibold text-w-strong">{skill.name}</p>
                      {skill.description && <p className="mt-0.5 text-w-xs text-w-muted">{skill.description}</p>}
                      {kit.kind === "skill" && skill.body && (
                        <pre className="mt-2 max-h-80 overflow-auto whitespace-pre-wrap rounded-md border border-w-line bg-w-card/70 p-2.5 font-mono text-w-2xs leading-relaxed text-w-text">
                          {skill.body}
                        </pre>
                      )}
                    </li>
                  ))}
                </ul>
              </section>
            )}
            {kit.manifest.mcp_servers.length > 0 && (
              <section className="rounded-xl border-2 border-w-line bg-w-card/70 p-4">
                <h2 className="flex items-center gap-2 text-w-sm font-semibold text-w-strong">
                  <Plugs size={16} weight="duotone" className="text-w-link" />
                  MCP servers ({kit.manifest.mcp_servers.length})
                </h2>
                <ul className="mt-3 space-y-2">
                  {kit.manifest.mcp_servers.map((server) => (
                    <li key={server.id} className="rounded-lg border border-w-line bg-w-paper p-3">
                      <p className="text-w-sm font-semibold text-w-strong">{server.name}</p>
                      <p className="mt-0.5 break-all font-mono text-w-2xs text-w-muted">{summarizeMcp(server.definition)}</p>
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        )}

        {(kit.manifest.rules.length > 0 || kit.manifest.schedules.length > 0 || kit.manifest.watches.length > 0) && (
          <div className="space-y-4">
            {kit.manifest.rules.length > 0 && (
              <section className="rounded-xl border-2 border-w-line bg-w-card/70 p-4">
                <h2 className="flex items-center gap-2 text-w-sm font-semibold text-w-strong">
                  <Scroll size={16} weight="duotone" className="text-w-link" />
                  Rules ({kit.manifest.rules.length})
                </h2>
                <ul className="mt-3 space-y-2">
                  {kit.manifest.rules.map((rule) => (
                    <li key={rule.id} className="rounded-lg border border-w-line bg-w-paper p-3 text-w-xs text-w-text">
                      <span className="font-semibold uppercase tracking-wide text-w-muted">{rule.scope}</span>
                      <p className="mt-1 whitespace-pre-wrap leading-relaxed">{rule.body}</p>
                    </li>
                  ))}
                </ul>
              </section>
            )}

            {kit.manifest.schedules.length > 0 && (
              <section className="rounded-xl border-2 border-w-line bg-w-card/70 p-4">
                <h2 className="flex items-center gap-2 text-w-sm font-semibold text-w-strong">
                  <CalendarDots size={16} weight="duotone" className="text-w-link" />
                  Schedules and conditional checks ({kit.manifest.schedules.length})
                </h2>
                <ul className="mt-3 space-y-2">
                  {kit.manifest.schedules.map((s) => {
                    const actionDetail = scheduleActionDetail(s);
                    const startsPaused = s.kind === "script" || s.kind === "http" || s.kind === "tool";
                    return (
                      <li key={s.id} className="rounded-lg border border-w-line bg-w-paper p-3">
                        <div className="flex flex-wrap items-baseline justify-between gap-2">
                          <span className="text-w-sm font-semibold text-w-strong">{s.name}</span>
                          <span className="font-mono text-w-2xs text-w-muted">
                            {scheduleKindLabel(s.kind)}
                            {s.cron_expression ? ` · ${s.cron_expression}` : ""}
                            {startsPaused ? " · installs paused" : ""}
                          </span>
                        </div>
                        {actionDetail && (
                          <code className="mt-1.5 block break-all rounded border border-w-line bg-w-card/80 px-2.5 py-1.5 font-mono text-w-xs text-w-text">
                            {actionDetail}
                          </code>
                        )}
                        {s.prompt && <p className="mt-1.5 text-w-xs leading-relaxed text-w-text2">{s.prompt}</p>}
                        {s.condition && (
                          <p className="mt-1.5 font-mono text-w-2xs text-w-muted">
                            Condition: {JSON.stringify(s.condition)} ({s.notify_mode})
                          </p>
                        )}
                      </li>
                    );
                  })}
                </ul>
              </section>
            )}

            {kit.manifest.watches.length > 0 && (
              <section className="rounded-xl border-2 border-w-line bg-w-card/70 p-4">
                <h2 className="flex items-center gap-2 text-w-sm font-semibold text-w-strong">
                  <Eye size={16} weight="duotone" className="text-w-link" />
                  Watches ({kit.manifest.watches.length})
                </h2>
                <ul className="mt-3 space-y-2">
                  {kit.manifest.watches.map((w) => (
                    <li key={w.id} className="rounded-lg border border-w-line bg-w-paper p-3">
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <span className="font-mono text-w-xs font-semibold text-w-strong">{w.event_type}</span>
                        <span className="text-w-2xs text-w-muted">{w.notify_mode}</span>
                      </div>
                      {w.note && <p className="mt-1 text-w-xs text-w-text2">{w.note}</p>}
                      {w.condition && <p className="mt-1 font-mono text-w-2xs text-w-muted">Condition: {JSON.stringify(w.condition)}</p>}
                    </li>
                  ))}
                </ul>
              </section>
            )}
          </div>
        )}
      </div>

      <footer className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t-2 border-w-line bg-w-paper px-6 py-2.5 text-w-xs text-w-muted">
        <Link href="/" className="font-semibold text-w-text2 hover:text-w-strong">
          Made with Loka
        </Link>
      </footer>
    </main>
  );
}
