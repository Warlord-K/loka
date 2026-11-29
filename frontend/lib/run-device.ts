export type RunShell = "fish" | "zsh" | "bash" | "sh";

export type RunnableCommand = { command: string; shell: RunShell | null };

const EXPLICIT_SHELLS: Record<string, RunShell> = {
  fish: "fish",
  zsh: "zsh",
  bash: "bash",
  sh: "sh",
};
const SHELL_FENCES: Record<string, true> = {
  bash: true,
  sh: true,
  shell: true,
  zsh: true,
  fish: true,
  console: true,
  shellsession: true,
};
const RUN_MAX = 2000;

export function shellForFence(lang: string | null | undefined): RunShell | null {
  const clean = lang?.trim().toLowerCase();
  return clean && Object.hasOwn(EXPLICIT_SHELLS, clean) ? EXPLICIT_SHELLS[clean] : null;
}

export function runnableFence(lang: string | null | undefined, raw: string): RunnableCommand | null {
  const clean = lang?.trim().toLowerCase();
  if (!clean || !Object.hasOwn(SHELL_FENCES, clean)) return null;
  const command = raw
    .split("\n")
    .map((line) => line.replace(/^\s*[$%]\s+/, "").trimEnd())
    .join("\n")
    .trim();
  if (!command || command.length > RUN_MAX || /<[A-Za-z][\w -]*>|\bYOUR_[A-Z_]+\b/.test(command)) return null;
  return { command, shell: shellForFence(clean) };
}

export function runCommandPayload(command: string, runOn?: string, shell?: RunShell | null) {
  return {
    body: `!${command}`,
    share_output: true,
    run_on: runOn,
    ...(shell ? { shell } : {}),
  };
}

export function defaultDevice(at: { devices: string[]; home: string | null; appRunner: string | null }): string | null {
  if (at.appRunner && at.devices.includes(at.appRunner)) return at.appRunner;
  if (at.home && at.devices.includes(at.home)) return at.home;
  return at.devices[0] ?? null;
}

export function devicePickerShown(at: { devices: string[]; chosen: string | null; home: string | null }): boolean {
  return at.devices.length > 1 || (at.chosen !== null && at.chosen !== at.home);
}

export function devicesLoading(at: { needed: boolean; devices: readonly unknown[] | null; appRunner: unknown }): boolean {
  return at.needed && (at.devices === null || at.appRunner === null);
}
