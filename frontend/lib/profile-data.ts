export const MAX_PROFILE_BYTES = 2 * 1024 * 1024;
export const MAX_PROFILE_SAMPLES = 50_000;
export const MAX_PROFILE_ENTRIES = 200_000;

const MAX_PROFILE_FRAMES = 50_000;
const MAX_STACK_DEPTH = 512;
const MAX_NAME_LENGTH = 1_000;
const UNITS = new Set(["bytes", "microseconds", "milliseconds", "nanoseconds", "seconds", "none"]);

export interface ProfileNode {
  id: number;
  frame: number | null;
  name: string;
  value: number;
  self: number;
  children: ProfileNode[];
}

export interface ProfileFunction {
  frame: number;
  name: string;
  self: number;
}

export interface SampledProfile {
  name: string;
  unit: string;
  sampleCount: number;
  total: number;
  root: ProfileNode;
  functions: ProfileFunction[];
}

type MutableNode = ProfileNode & { byFrame: Map<number, MutableNode> };

function record(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function unsupported(): never {
  throw new Error("This file is not a supported sampled Speedscope profile.");
}

export function parseSpeedscopeProfile(value: unknown): SampledProfile {
  const document = record(value) ?? unsupported();
  const shared = record(document.shared) ?? unsupported();
  const rawFrames = Array.isArray(shared.frames) ? shared.frames : unsupported();
  const rawProfiles = Array.isArray(document.profiles) ? document.profiles : unsupported();
  if (!rawFrames.length || rawFrames.length > MAX_PROFILE_FRAMES) unsupported();

  const frames = rawFrames.map((raw) => {
    const frame = record(raw) ?? unsupported();
    if (typeof frame.name !== "string" || !frame.name.trim() || frame.name.length > MAX_NAME_LENGTH) unsupported();
    return frame.name;
  });
  const profile = rawProfiles.map(record).find((item) => item?.type === "sampled") ?? unsupported();
  if (typeof profile.unit !== "string" || !UNITS.has(profile.unit)) unsupported();
  const samples = Array.isArray(profile.samples) ? profile.samples : unsupported();
  const weights = Array.isArray(profile.weights) ? profile.weights : unsupported();
  if (!samples.length || samples.length > MAX_PROFILE_SAMPLES || weights.length !== samples.length) unsupported();

  let entries = 0;
  let nextId = 1;
  const root: MutableNode = { id: 0, frame: null, name: typeof profile.name === "string" && profile.name.trim() ? profile.name.slice(0, MAX_NAME_LENGTH) : "Profile", value: 0, self: 0, children: [], byFrame: new Map() };
  const self = frames.map(() => 0);

  for (let sampleIndex = 0; sampleIndex < samples.length; sampleIndex += 1) {
    const stack = samples[sampleIndex];
    const weight = weights[sampleIndex];
    if (!Array.isArray(stack) || stack.length > MAX_STACK_DEPTH || typeof weight !== "number" || !Number.isFinite(weight) || weight < 0) unsupported();
    entries += stack.length;
    if (entries > MAX_PROFILE_ENTRIES) unsupported();
    root.value += weight;
    let node = root;
    for (const frameIndex of stack) {
      if (!Number.isInteger(frameIndex) || frameIndex < 0 || frameIndex >= frames.length) unsupported();
      let child = node.byFrame.get(frameIndex);
      if (!child) {
        child = { id: nextId, frame: frameIndex, name: frames[frameIndex], value: 0, self: 0, children: [], byFrame: new Map() };
        nextId += 1;
        node.byFrame.set(frameIndex, child);
        node.children.push(child);
      }
      child.value += weight;
      node = child;
    }
    if (stack.length) {
      node.self += weight;
      self[stack[stack.length - 1]] += weight;
    } else {
      root.self += weight;
    }
  }
  if (!Number.isFinite(root.value) || root.value <= 0) unsupported();

  const pending: MutableNode[] = [root];
  while (pending.length) {
    const node = pending.pop() as MutableNode;
    node.children.sort((a, b) => b.value - a.value || a.name.localeCompare(b.name));
    pending.push(...(node.children as MutableNode[]));
    node.byFrame.clear();
  }

  return {
    name: root.name,
    unit: profile.unit,
    sampleCount: samples.length,
    total: root.value,
    root,
    functions: frames
      .map((name, frame) => ({ frame, name, self: self[frame] }))
      .filter((item) => item.self > 0)
      .sort((a, b) => b.self - a.self || a.name.localeCompare(b.name)),
  };
}
