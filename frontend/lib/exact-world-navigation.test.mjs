import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";

function worldShellSources() {
  const shellDir = new URL("../components/world/shell/", import.meta.url);
  const files = readdirSync(shellDir)
    .filter((name) => name.endsWith(".ts") || name.endsWith(".tsx"))
    .sort()
    .map((name) => ({ name: `shell/${name}`, source: readFileSync(new URL(name, shellDir), "utf8") }));
  return [{ name: "world-game.tsx", source: readFileSync(new URL("../components/world/world-game.tsx", import.meta.url), "utf8") }, ...files];
}
import ts from "typescript";
import { applyNavigationDestination, consumeMessageFocus, conversationIsForeground, foregroundWindowLayer, guardedDetailLoader, mergeReportCandidates, raiseWindowLayer, navigationRequests, reportCollection, resolveMessageJump, resolveExactDestination, revealExactMap, runNavigation } from "./exact-world-navigation.ts";
import { damerauLevenshtein, paletteScore, termsScore, words } from "./palette-search.ts";

test("documents and canvases resolve to separate libraries", () => {
  assert.equal(reportCollection({ kind: "doc" }), "reports");
  assert.equal(reportCollection({ kind: "canvas" }), "workspaces");
});

test("report link candidates merge both libraries and linked details by canonical id", () => {
  const report = { id: "report", title: "Notes" };
  const workspace = { id: "workspace", title: "Board" };
  const linked = { id: "workspace", title: "Board from link" };
  assert.deepEqual(mergeReportCandidates([report], [workspace], [linked]), [report, linked]);
});

function calledName(expression) {
  if (ts.isIdentifier(expression)) return expression.text;
  if (!ts.isPropertyAccessExpression(expression)) return null;
  const owner = calledName(expression.expression);
  return owner ? `${owner}.${expression.name.text}` : expression.name.text;
}

function directCallbackSink(fn) {
  let node = fn;
  const properties = [];
  while (node.parent) {
    const parent = node.parent;
    if (ts.isPropertyAssignment(parent) && parent.initializer === node) {
      if (ts.isIdentifier(parent.name) || ts.isStringLiteral(parent.name)) properties.push(parent.name.text);
      node = parent.parent;
      continue;
    }
    if (ts.isObjectLiteralExpression(parent) || ts.isArrayLiteralExpression(parent) || ts.isParenthesizedExpression(parent)) {
      node = parent;
      continue;
    }
    if (ts.isCallExpression(parent) && parent.arguments.includes(node)) {
      return { call: parent, name: calledName(parent.expression), properties };
    }
    return null;
  }
  return null;
}

function isSurfaceNavigation(sink) {
  if (sink.name !== "navigate" && sink.name !== "navigateRef.current") return false;
  if (!sink.properties.includes("show")) return false;
  const target = sink.call.arguments[0];
  if (!target || !ts.isObjectLiteralExpression(target)) return false;
  return target.properties.some((property) => ts.isPropertyAssignment(property)
    && (ts.isIdentifier(property.name) || ts.isStringLiteral(property.name))
    && property.name.text === "kind"
    && ts.isStringLiteral(property.initializer)
    && property.initializer.text === "surface");
}

function directValueSink(reference) {
  let node = reference;
  while (node.parent) {
    const parent = node.parent;
    if ((ts.isPropertyAssignment(parent) && parent.initializer === node)
      || ts.isObjectLiteralExpression(parent)
      || ts.isArrayLiteralExpression(parent)
      || ts.isParenthesizedExpression(parent)) {
      node = parent;
      continue;
    }
    if (ts.isCallExpression(parent) && parent.arguments.includes(node)) return calledName(parent.expression);
    return null;
  }
  return null;
}

function isHookDependency(reference) {
  const dependencies = reference.parent;
  if (!ts.isArrayLiteralExpression(dependencies) || !dependencies.elements.includes(reference)) return false;
  const call = dependencies.parent;
  if (!ts.isCallExpression(call) || call.arguments[1] !== dependencies) return false;
  return ["useCallback", "useEffect", "useLayoutEffect", "useMemo", "useForegroundAction"].includes(calledName(call.expression));
}

function foregroundBoundaryViolations(source) {
  const file = ts.createSourceFile("world-game.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const setters = new Set();
  const declarationNames = new Set();
  const visitDeclarations = (node) => {
    if (ts.isVariableDeclaration(node) && node.initializer && ts.isCallExpression(node.initializer)) {
      const hook = calledName(node.initializer.expression);
      if (hook === "useForegroundState" && ts.isArrayBindingPattern(node.name)) {
        const setter = node.name.elements[1];
        if (setter && ts.isBindingElement(setter) && ts.isIdentifier(setter.name)) {
          setters.add(setter.name.text);
          declarationNames.add(setter.name);
        }
      } else if (hook === "useForegroundAction" && ts.isIdentifier(node.name)) {
        setters.add(node.name.text);
        declarationNames.add(node.name);
      }
    }
    ts.forEachChild(node, visitDeclarations);
  };
  visitDeclarations(file);
  const violations = [];
  const visitReferences = (node) => {
    if (ts.isIdentifier(node) && setters.has(node.text) && !declarationNames.has(node)) {
      let current = node;
      let approved = false;
      if (ts.isCallExpression(node.parent) && node.parent.expression === node) {
        while (current.parent) {
          const parent = current.parent;
          if (ts.isFunctionLike(parent)) {
            if (parent.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.AsyncKeyword)) break;
            const sink = directCallbackSink(parent);
            if (!sink) break;
            if (["commitForeground", "showAuxiliary", "navigateSurface", "applyNavigationDestination", "useForegroundAction"].includes(sink.name) || isSurfaceNavigation(sink)) approved = true;
            break;
          }
          current = parent;
        }
      }
      if (!approved && (directValueSink(node) === "applyNavigationDestination" || isHookDependency(node))) approved = true;
      if (!approved) {
        const location = file.getLineAndCharacterOfPosition(node.getStart(file));
        violations.push(`${node.text}:${location.line + 1}`);
      }
    }
    ts.forEachChild(node, visitReferences);
  };
  visitReferences(file);
  return { protectedCount: setters.size, violations };
}

function facadeRegistrations(source, facadeName) {
  const file = ts.createSourceFile("navigation-details.ts", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);
  const imports = new Set();
  const collectImports = (node) => {
    if (ts.isImportSpecifier(node)) imports.add(node.name.text);
    ts.forEachChild(node, collectImports);
  };
  collectImports(file);
  const registrations = new Set();
  const visit = (node, insideFacade = false) => {
    const inFacade = insideFacade || (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === facadeName);
    if (inFacade && ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression) && node.expression.text.endsWith("Api")) {
      registrations.add(`${node.expression.text}.${node.name.text}`);
    }
    if (inFacade && ts.isCallExpression(node) && ts.isIdentifier(node.expression) && imports.has(node.expression.text)) registrations.add(node.expression.text);
    ts.forEachChild(node, (child) => visit(child, inFacade));
  };
  visit(file);
  return registrations;
}

function namedFunction(file, name) {
  let found;
  const visit = (node) => {
    if (found) return;
    if (ts.isFunctionDeclaration(node) && node.name?.text === name) found = node;
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.name.text === name && node.initializer) {
      if (ts.isFunctionLike(node.initializer)) found = node.initializer;
      if (ts.isCallExpression(node.initializer) && node.initializer.arguments[0] && ts.isFunctionLike(node.initializer.arguments[0])) found = node.initializer.arguments[0];
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return found;
}

function detailBoundaryViolations(source, names, registrations, excluded = []) {
  const file = ts.createSourceFile("detail-reader.tsx", source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const owners = new Set([...registrations].filter((registration) => registration.includes(".")).map((registration) => registration.split(".")[0]));
  const functions = new Set([...registrations].filter((registration) => !registration.includes(".")));
  const aliases = new Map([...owners].map((owner) => [owner, owner]));
  const functionAliases = new Map([...functions].map((fn) => [fn, fn]));
  const collectAliases = (node) => {
    if (ts.isImportSpecifier(node)) {
      const imported = node.propertyName?.text ?? node.name.text;
      if (owners.has(imported)) aliases.set(node.name.text, imported);
      if (functions.has(imported)) functionAliases.set(node.name.text, imported);
    }
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && node.initializer && ts.isIdentifier(node.initializer)) {
      const owner = aliases.get(node.initializer.text);
      if (owner) aliases.set(node.name.text, owner);
      const fn = functionAliases.get(node.initializer.text);
      if (fn) functionAliases.set(node.name.text, fn);
    }
    ts.forEachChild(node, collectAliases);
  };
  collectAliases(file);
  const violations = [];
  const excludedNames = new Set(excluded);
  const inspect = (root) => {
    const visit = (node) => {
      if (ts.isFunctionDeclaration(node) && node.name && excludedNames.has(node.name.text)) return;
      if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && excludedNames.has(node.name.text)) return;
      let registration;
      if (ts.isPropertyAccessExpression(node) && ts.isIdentifier(node.expression)) registration = `${aliases.get(node.expression.text) ?? node.expression.text}.${node.name.text}`;
      if (ts.isElementAccessExpression(node) && ts.isIdentifier(node.expression) && ts.isStringLiteral(node.argumentExpression)) registration = `${aliases.get(node.expression.text) ?? node.expression.text}.${node.argumentExpression.text}`;
      if (registration && registrations.has(registration)) {
        const location = file.getLineAndCharacterOfPosition(node.getStart(file));
        violations.push(`${registration}:${location.line + 1}`);
      }
      if (ts.isIdentifier(node) && functionAliases.has(node.text)
        && !ts.isImportSpecifier(node.parent)
        && !(ts.isVariableDeclaration(node.parent) && node.parent.name === node)
        && !(ts.isPropertyAccessExpression(node.parent) && node.parent.name === node)) {
        const location = file.getLineAndCharacterOfPosition(node.getStart(file));
        violations.push(`${functionAliases.get(node.text)}:${location.line + 1}`);
      }
      if (ts.isVariableDeclaration(node) && ts.isObjectBindingPattern(node.name) && ts.isIdentifier(node.initializer)) {
        const owner = aliases.get(node.initializer.text) ?? node.initializer.text;
        for (const element of node.name.elements) {
          const member = element.propertyName && (ts.isIdentifier(element.propertyName) || ts.isStringLiteral(element.propertyName))
            ? element.propertyName.text
            : ts.isIdentifier(element.name) ? element.name.text : null;
          const candidate = member ? `${owner}.${member}` : null;
          if (candidate && registrations.has(candidate)) {
            const location = file.getLineAndCharacterOfPosition(element.getStart(file));
            violations.push(`${candidate}:${location.line + 1}`);
          }
        }
      }
      ts.forEachChild(node, visit);
    };
    visit(root);
  };
  if (names === null) inspect(file);
  else for (const name of names) {
      const root = namedFunction(file, name);
      assert.ok(root, `missing ${name}`);
      inspect(root);
    }
  return violations;
}

test("guarded detail reads suppress stale results and errors", async () => {
  const loader = guardedDetailLoader();
  const firstValue = Promise.withResolvers();
  const first = loader.begin();
  const pendingValue = first.read(() => firstValue.promise);
  const second = loader.begin();
  firstValue.resolve("old");
  assert.deepEqual(await pendingValue, { status: "stale" });
  assert.deepEqual(await second.read(async () => "new"), { status: "ready", value: "new" });

  const oldError = Promise.withResolvers();
  const errorIntent = loader.begin();
  const pendingError = errorIntent.read(() => oldError.promise);
  loader.invalidate();
  oldError.reject(new Error("old"));
  assert.deepEqual(await pendingError, { status: "stale" });
});

test("conversation foreground follows the top surface, viewport and browser visibility", () => {
  const desktop = { documentVisible: true, top: "chat", wide: true };
  assert.equal(conversationIsForeground(desktop, "chat"), true);
  assert.equal(conversationIsForeground({ ...desktop, mobileList: true }, "chat"), false);
  assert.equal(conversationIsForeground({ ...desktop, documentVisible: false }, "chat"), false);
  assert.equal(conversationIsForeground({ ...desktop, top: "agent:juniper" }, "agent"), true);
  assert.equal(conversationIsForeground({ ...desktop, top: "reports", sideMounted: true }, "side"), true);
  assert.equal(conversationIsForeground({ ...desktop, top: "reports", sideMounted: true, wide: false }, "side"), false);
  assert.equal(conversationIsForeground({ ...desktop, top: "covered", sideMounted: true }, "side"), false);
  assert.equal(conversationIsForeground({ ...desktop, top: "workbench", workbenchOpen: true }, "workbench"), true);
  assert.equal(conversationIsForeground({ ...desktop, top: "workbench", workbenchOpen: true }, "agent"), false);
});

test("report readers keep the newest intent across A to B to A and rapid revision picks", async () => {
  const reports = guardedDetailLoader();
  let selected = "a";
  const firstAValue = Promise.withResolvers();
  const firstA = reports.begin(() => selected === "a");
  const pendingFirstA = firstA.read(() => firstAValue.promise);
  selected = "b";
  const b = reports.begin(() => selected === "b");
  assert.deepEqual(await b.read(async () => "b"), { status: "ready", value: "b" });
  selected = "a";
  const secondA = reports.begin(() => selected === "a");
  assert.deepEqual(await secondA.read(async () => "new-a"), { status: "ready", value: "new-a" });
  firstAValue.resolve("old-a");
  assert.deepEqual(await pendingFirstA, { status: "stale" });

  const revisions = guardedDetailLoader();
  const oldRevisionValue = Promise.withResolvers();
  const oldRevision = revisions.begin(() => selected === "a");
  const pendingOldRevision = oldRevision.read(() => oldRevisionValue.promise);
  const newRevision = revisions.begin(() => selected === "a");
  assert.deepEqual(await newRevision.read(async () => 3), { status: "ready", value: 3 });
  oldRevisionValue.resolve(2);
  assert.deepEqual(await pendingOldRevision, { status: "stale" });
});

test("controlled detail readers use the guarded API facade", () => {
  const facade = readFileSync(new URL("./navigation-details.ts", import.meta.url), "utf8");
  const registrations = facadeRegistrations(facade, "navigationDetails");
  const collections = facadeRegistrations(facade, "navigationCollections");
  assert.ok(registrations.size > 0);
  assert.ok(collections.size > 0);
  const shellFiles = worldShellSources();
  const navStore = readFileSync(new URL("../components/world/shell/navigation-store.ts", import.meta.url), "utf8");
  const shellProvider = readFileSync(new URL("../components/world/shell/world-shell-provider.tsx", import.meta.url), "utf8");
  const reports = readFileSync(new URL("../components/world/reports-ui.tsx", import.meta.url), "utf8");
  const lists = readFileSync(new URL("../components/world/items-ui.tsx", import.meta.url), "utf8");
  const chat = readFileSync(new URL("../components/world/chat.tsx", import.meta.url), "utf8");
  const quest = readFileSync(new URL("../components/world/quest-room.tsx", import.meta.url), "utf8");
  const thread = readFileSync(new URL("../components/world/thread-panel.tsx", import.meta.url), "utf8");
  for (const file of shellFiles) {
    assert.deepEqual(detailBoundaryViolations(file.source, null, registrations), [], file.name);
    assert.deepEqual(detailBoundaryViolations(file.source, null, collections, ["loadChatUnread"]), [], file.name);
  }
  assert.deepEqual(detailBoundaryViolations(reports, null, registrations), []);
  assert.deepEqual(detailBoundaryViolations(lists, null, registrations), []);
  assert.deepEqual(detailBoundaryViolations(chat, null, registrations), []);
  assert.deepEqual(detailBoundaryViolations(quest, null, registrations), []);
  assert.deepEqual(detailBoundaryViolations(thread, null, registrations), []);
  assert.match(navStore, /const questRoomOpen = [^;]+;/);
  assert.match(shellProvider, /sideHostRef\.current = [^;]+questRoomOpen;/);
});

test("room message links and search hits share the guarded quest opener", () => {
  const facade = readFileSync(new URL("./navigation-details.ts", import.meta.url), "utf8");
  const api = readFileSync(new URL("./world.ts", import.meta.url), "utf8");
  const resolver = readFileSync(new URL("../components/world/shell/navigation-resolver.ts", import.meta.url), "utf8");
  const palette = readFileSync(new URL("../components/world/desktop-command-palette.tsx", import.meta.url), "utf8");
  const roomBranch = resolver.indexOf("if (link.task_id)");
  const channelBranch = resolver.indexOf("if (link.channel_id && Number.isSafeInteger(messageId))", roomBranch);
  const agentBranch = resolver.indexOf("else if (link.agent_id)", channelBranch);
  assert.ok(roomBranch > 0 && channelBranch > roomBranch && agentBranch > channelBranch);
  assert.match(resolver, /target\.kind === "quest"[\s\S]+return \{ kind: "quest", id: page\.task\.id, agentId: page\.task\.assigned_agent_id, page, item: target\.item \}/);
  assert.match(resolver, /navigationDetails\.quest\(details, link\.task_id, undefined, undefined, link\.ref\)/);
  assert.match(resolver, /id: page\.room\.task_id \?\? page\.task\.id[\s\S]+item: link\.ref/);
  assert.match(facade, /worldApi\.questRoom\(id, after, since, focus\)/);
  assert.match(api, /if \(focus\) q\.set\("focus", focus\)/);
  assert.match(palette, /value={`hit:message:\$\{hit\.ref\}`}[\s\S]+onSelect=\{\(\) => selectRecord\(\(\) => openMessage\(hit\)\)\}/);
});

test("quest start cards open their room before decisions load", () => {
  const card = readFileSync(new URL("../components/world/chat-kit.tsx", import.meta.url), "utf8");
  const taskGuard = card.indexOf("const taskId = typeof meta.task_id");
  const roomAction = card.indexOf("Open task room", taskGuard);
  const summary = card.indexOf("<QuestDecisionSummary", taskGuard);
  assert.ok(taskGuard > 0 && summary > taskGuard && roomAction > summary);
  assert.match(card, /taskId \? "Work started\. Open the task room to follow the swarm\."/);
  assert.match(card, /world:open-quest[\s\S]+detail: \{ taskId, agentId: null \}/);
  const decisionSummary = card.slice(card.indexOf("function QuestDecisionSummary"), card.indexOf("export function QuestCard"));
  assert.doesNotMatch(decisionSummary, /onClick=/);
});

test("detail boundary rejects direct, awaited, aliased and destructured reads", () => {
  const facade = readFileSync(new URL("./navigation-details.ts", import.meta.url), "utf8");
  const registrations = facadeRegistrations(facade, "navigationDetails");
  for (const bypass of [
    `async function navigate() { await reportsApi.get("report"); }`,
    `function navigate() { const load = reportsApi.get; return load("report"); }`,
    `async function navigate() { const { get: load } = reportsApi; return await load("report"); }`,
    `async function navigate() { return await reportsApi["get"]("report"); }`,
    `import { reportsApi as api } from "./reports"; async function navigate() { return await api.get("report"); }`,
    `async function navigate() { const api = reportsApi; return await api.get("report"); }`,
    `const load = () => reportsApi.get("report");`,
    `import { resolveMessage as read } from "../components/world/message-links"; const load = () => read("msg");`,
  ]) assert.ok(detailBoundaryViolations(bypass, null, registrations).length >= 1);
});

test("collection boundary rejects a module-level controller bypass", () => {
  const facade = readFileSync(new URL("./navigation-details.ts", import.meta.url), "utf8");
  const collections = facadeRegistrations(facade, "navigationCollections");
  assert.ok(detailBoundaryViolations(`const refresh = () => worldApi.channels();`, null, collections).length >= 1);
});

test("foreground state changes stay inside navigation controller sinks", () => {
  let protectedCount = 0;
  for (const file of worldShellSources()) {
    const result = foregroundBoundaryViolations(file.source);
    protectedCount += result.protectedCount;
    assert.deepEqual(result.violations, [], file.name);
  }
  assert.ok(protectedCount > 0);
});

test("foreground boundary rejects escaped handlers and delayed completions", () => {
  const valid = `
    const useForegroundState = useState;
    const useForegroundAction = useCallback;
    const [open, setOpen] = useForegroundState(false);
    const [layer, setLayer] = useForegroundState("map");
    const raise = useForegroundAction(() => setLayer("agent"), []);
    commitForeground(() => setOpen(true));
    commitForeground(() => raise());
    navigateSurface(() => setOpen(true));
    applyNavigationDestination(target, { open: () => setOpen(true) });
    navigate({ kind: "surface", show: () => setOpen(true) });
    navigateRef.current({ kind: "surface", show: () => setOpen(true) });
    useCallback(() => {}, [raise]);
  `;
  assert.deepEqual(foregroundBoundaryViolations(valid), { protectedCount: 3, violations: [] });
  for (const invalid of [
    `const useForegroundState = useState; const [open, setOpen] = useForegroundState(false); <Button onClick={() => setOpen(true)} />;`,
    `const useForegroundState = useState; const [open, setOpen] = useForegroundState(false); <Dialog onOpen={setOpen} />;`,
    `const useForegroundState = useState; const [open, setOpen] = useForegroundState(false); async function completed() { await save(); setOpen(true); }`,
    `const useForegroundState = useState; const [open, setOpen] = useForegroundState(false); commitForeground(() => wait.then(setOpen));`,
    `const useForegroundState = useState; const [open, setOpen] = useForegroundState(false); commitForeground(() => setTimeout(setOpen, 0));`,
    `const useForegroundState = useState; const [open, setOpen] = useForegroundState(false); commitForeground(() => wait.then(() => setOpen(true)));`,
    `const useForegroundState = useState; const [open, setOpen] = useForegroundState(false); commitForeground(() => { function later() { setOpen(true); } later(); });`,
    `const useForegroundState = useState; const [open, setOpen] = useForegroundState(false); navigate({ kind: "surface", show: async () => setOpen(true) });`,
    `const useForegroundState = useState; const [open, setOpen] = useForegroundState(false); navigate({ kind: "agent", show: () => setOpen(true) });`,
    `const useForegroundAction = useCallback; const raise = useForegroundAction(() => setLayer("agent"), []); <Button onClick={raise} />;`,
    `const useForegroundAction = useCallback; const raise = useForegroundAction(() => setLayer("agent"), []); useEffect(raise, []);`,
  ]) assert.equal(foregroundBoundaryViolations(invalid).violations.length, 1);
});

const home = "home";
const away = "away";
const region = (id) => ({ region: { id, name: id } });
const item = (id, kind, region_id = null) => ({ id, kind, region_id, name: id });
const reader = (row) => ({
  home,
  team: async () => ({ id: "team" }),
  item: async () => row,
  region: async (id) => region(id.toLowerCase()),
});

function openExactDestination(link, read, current, actions) {
  return runNavigation(current, () => resolveExactDestination(link, read, current), actions.closePanels, (destination) => {
    actions.updateLink(destination.kind, destination.id);
    if (destination.kind === "team") actions.showTeam();
    else if (destination.kind === "list") actions.showList();
    else if (destination.map) actions.showMap(destination.map);
  }, actions.unavailable);
}

const destinations = [
  { kind: "team", id: "team" },
  { kind: "list", id: "checklist", row: item("checklist", "list") },
  { kind: "list", id: "reminder", row: item("reminder", "timer") },
  { kind: "region", id: home, regionId: home },
  { kind: "region", id: away, regionId: away },
  { kind: "place", id: "building", row: item("building", "building"), regionId: home },
  { kind: "place", id: "npc", row: item("npc", "npc", away), regionId: away },
];

const startingViews = [
  { name: "desktop baseline", current: home },
  { name: "room interior", current: home, room: "room" },
  { name: "saved Quick Chat", current: home, panel: "quick" },
  { name: "open report and side chat", current: home, panel: "report" },
  { name: "Quests tab in an already-mounted Board", current: home, panel: "quests" },
  { name: "another region", current: away },
  { name: "mobile interior", current: home, room: "room", panel: "chat" },
];

for (const destination of destinations) {
  for (const start of startingViews) {
    test(`${destination.id} from ${start.name}`, async () => {
      const steps = [];
      let current = start.current;
      let room = start.room;
      let panel = start.panel;
      const engine = {
        currentPlace: () => room,
        leaveRoom(instant) {
          assert.equal(instant, true);
          steps.push("leave");
          room = null;
        },
      };
      const reveal = (place) => steps.push(place?.id ?? "outdoors");
      const travel = (target) => {
        steps.push(`travel:${target.regionId}`);
        current = target.regionId;
        room = null;
        revealExactMap(target, current, engine, travel, reveal);
      };
      await openExactDestination(
        { kind: destination.kind, id: destination.id.toUpperCase() },
        reader(destination.row),
        () => true,
        {
          closePanels: () => { steps.push("close"); panel = null; },
          updateLink: (kind, id) => steps.push(`${kind}:${id}`),
          showTeam: () => { steps.push("teams"); panel = "teams"; },
          showList: () => { steps.push("lists"); panel = "lists"; },
          showMap: (target) => revealExactMap(target, current, engine, travel, reveal),
          unavailable: () => assert.fail("valid destination"),
        },
      );
      const expected = ["close", `${destination.kind}:${destination.id}`];
      if (destination.regionId) {
        if (destination.regionId !== start.current) expected.push(`travel:${destination.regionId}`);
        else if (start.room) expected.push("leave");
        expected.push(destination.row?.id ?? "outdoors");
        assert.equal(panel, null);
      } else {
        expected.push(destination.kind === "team" ? "teams" : "lists");
        assert.equal(room, start.room);
      }
      assert.deepEqual(steps, expected);
    });
  }
}

const unexpectedNavigation = {
  closePanels: () => assert.fail("closed the current panel"),
  updateLink: () => assert.fail("changed the current URL"),
  showTeam: () => assert.fail("opened Teams"),
  showList: () => assert.fail("opened Lists"),
  showMap: () => assert.fail("changed the map"),
  unavailable: () => assert.fail("announced a superseded result"),
};

test("a panel that refuses to close keeps its view and URL", async () => {
  await openExactDestination({ kind: "team", id: "team" }, reader(), () => true, {
    ...unexpectedNavigation,
    closePanels: () => false,
  });
});

for (const destination of destinations) {
  test(`a superseded ${destination.id} response keeps the current view`, async () => {
    let current = true;
    const pending = openExactDestination(
      destination,
      reader(destination.row),
      () => current,
      unexpectedNavigation,
    );
    current = false;
    await pending;
  });
}

test("a list response held until after opening a report cannot navigate", async () => {
  let selection = "list";
  const list = Promise.withResolvers();
  const pending = openExactDestination(
    { kind: "list", id: "checklist" },
    { ...reader(), item: () => list.promise },
    () => selection === "list",
    unexpectedNavigation,
  );
  selection = "report";
  list.resolve(item("checklist", "list"));
  await pending;
});

for (const [link, read] of [
  [{ kind: "team", id: "hidden" }, { ...reader(), team: async () => { throw new Error("404"); } }],
  [{ kind: "list", id: "wrong-kind" }, reader(item("wrong-kind", "building"))],
  [{ kind: "place", id: "wrong-kind" }, reader(item("wrong-kind", "list"))],
  [{ kind: "place", id: "closed-road" }, { ...reader(item("closed-road", "building", away)), region: async () => { throw new Error("404"); } }],
  [{ kind: "region", id: "hidden" }, { ...reader(), region: async () => { throw new Error("404"); } }],
]) {
  test(`${link.kind} validation failure keeps the current view and URL`, async () => {
    let unavailable = 0;
    await openExactDestination(link, read, () => true, {
      ...unexpectedNavigation,
      unavailable: () => { unavailable += 1; },
    });
    assert.equal(unavailable, 1);
  });
}

const foregroundDestinations = [
  { name: "agent", application: { kind: "agent" }, panel: "agent" },
  { name: "quest", application: { kind: "quest" }, panel: "history" },
  { name: "report", application: { kind: "report" }, panel: "reports" },
  { name: "canvas", application: { kind: "canvas" }, panel: "reports" },
  { name: "team", application: { kind: "team" }, panel: "board", board: "teams", closeTerminal: true },
  { name: "list", application: { kind: "list" }, panel: "lists", closeTerminal: true },
  { name: "to-do", application: { kind: "todo" }, panel: "lists" },
  { name: "person", application: { kind: "person" }, panel: "people" },
  { name: "channel", application: { kind: "channel" }, panel: "chat" },
  { name: "channel message", application: { kind: "message" }, options: { messageTarget: "channel" }, panel: "chat" },
  { name: "agent message", application: { kind: "message" }, options: { messageTarget: "agent" }, panel: "agent", policyPanel: "chat" },
  { name: "reply", application: { kind: "message" }, options: { messageTarget: "channel", threadedMessage: true }, panel: "chat" },
  { name: "region", application: { kind: "region" }, panel: "map", leaveInterior: true, closeTerminal: true },
  { name: "place", application: { kind: "place" }, panel: "map", leaveInterior: true, closeTerminal: true },
  { name: "practice", application: { kind: "practice" }, panel: "academy" },
  { name: "lesson", application: { kind: "lesson" }, panel: "academy" },
  { name: "academy", application: { kind: "academy" }, panel: "academy" },
];

const foregroundStarts = [
  { name: "world map", panel: "map" },
  { name: "building interior", panel: "map", interior: "library" },
  { name: "Quick Chat", panel: "quick" },
  { name: "Reports", panel: "reports" },
  { name: "wrong board tab", panel: "board", board: "quests" },
  { name: "organization switcher", panel: "map", overlay: "org" },
  { name: "Settings", panel: "settings", overlay: "settings" },
  { name: "another region", panel: "map", region: away },
  { name: "mobile width", panel: "chat", viewport: 390 },
  { name: "Folder Workshop", panel: "workshop", overlay: "workshop" },
  { name: "Changelog", panel: "changelog", overlay: "changelog" },
  { name: "mounted terminal", panel: "terminal", terminal: true },
];

function foregroundActions(state, mapKind) {
  const show = (panel) => { state.panel = panel; };
  return {
    closePanels: () => {
      state.closed = (state.closed ?? 0) + 1;
      state.panel = "map";
      state.overlay = null;
      state.board = null;
    },
    closeTerminal: () => { state.terminal = false; },
    showBoard: (board) => { state.board = board; },
    prepare: () => { state.prepared += 1; },
    surface: () => show("surface"),
    agent: () => show("agent"),
    quest: () => show("history"),
    reports: () => {
      state.overlay = null;
      show("reports");
    },
    academy: () => show("academy"),
    todo: () => show("lists"),
    person: () => show("people"),
    channel: () => show("chat"),
    chatAgent: () => show("chat"),
    messageAgent: () => show("agent"),
    messageChannel: () => show("chat"),
    message: () => { state.messageApplied += 1; },
    team: () => show("board"),
    list: () => show("lists"),
    map: () => {
      const target = { regionId: home, region: null, place: mapKind === "place" ? item("building", "building") : null, label: "Home" };
      const engine = {
        currentPlace: () => state.interior,
        leaveRoom: () => { state.interior = null; },
      };
      const reveal = () => show("map");
      const travel = (next) => {
        state.region = next.regionId;
        state.interior = null;
        revealExactMap(next, state.region, engine, travel, reveal);
      };
      revealExactMap(target, state.region, engine, travel, reveal);
    },
  };
}

for (const destination of foregroundDestinations) {
  for (const start of foregroundStarts) {
    test(`${destination.name} production navigation from ${start.name}`, async () => {
      const state = {
        panel: start.panel,
        overlay: start.overlay ?? null,
        interior: start.interior ?? null,
        region: start.region ?? home,
        board: start.board ?? null,
        terminal: Boolean(start.terminal),
        closed: 0,
        prepared: 0,
        messageApplied: 0,
      };
      const requests = navigationRequests();
      const request = requests.begin();
      let transition;
      await runNavigation(request.current, () => destination.application, () => true, (application) => {
        transition = applyNavigationDestination(application, foregroundActions(state, destination.application.kind), {
          ...destination.options,
        });
      }, () => assert.fail("available destination"));
      assert.equal(transition.panel, destination.policyPanel ?? destination.panel);
      assert.equal(transition.board, destination.board);
      assert.equal(transition.keepConversations, transition.panel !== "map");
      assert.equal(transition.leaveInterior, destination.leaveInterior);
      assert.equal(transition.closeTerminal, Boolean(destination.closeTerminal));
      assert.equal(transition.overlay, destination.application.kind === "report" || destination.application.kind === "canvas" ? true : undefined);
      assert.equal(state.panel, destination.panel);
      assert.equal(state.overlay, null);
      assert.equal(state.interior, transition.leaveInterior ? null : start.interior ?? null);
      assert.equal(state.region, transition.leaveInterior ? home : start.region ?? home);
      assert.equal(state.board, transition.overlay ? start.board ?? null : destination.board ?? null);
      assert.equal(state.terminal, transition.closeTerminal ? false : Boolean(start.terminal));
      assert.equal(state.closed, transition.overlay ? 0 : 1);
      assert.equal(state.prepared, transition.overlay ? 0 : 1);
      assert.equal(state.messageApplied, destination.application.kind === "message" ? 1 : 0);
    });
  }
}

for (const underlying of [
  { name: "Lists", panel: "lists", list: "weekly" },
  { name: "Quest Board", panel: "board", board: "quests" },
  { name: "selected quest", panel: "history", quest: "quest-1" },
]) {
  test(`Reports overlays ${underlying.name} without replacing its state`, () => {
    const state = { ...underlying, visible: underlying.panel };
    const transition = applyNavigationDestination({ kind: "report" }, {
      ...foregroundActions(state, "report"),
      closePanels: () => assert.fail("replaced the underlying panel"),
      prepare: () => assert.fail("ran destructive foreground preparation"),
      reports: () => { state.visible = "reports"; },
    });
    assert.equal(transition.overlay, true);
    assert.equal(state.visible, "reports");
    assert.equal(state.panel, underlying.panel);
    assert.equal(state.list, underlying.list);
    assert.equal(state.board, underlying.board);
    assert.equal(state.quest, underlying.quest);
  });
}

test("a loaded list keeps the mounted terminal", async () => {
  const state = { panel: "terminal", overlay: null, interior: null, region: home, board: null, terminal: true, prepared: 0, messageApplied: 0 };
  const requests = navigationRequests();
  const request = requests.begin();
  let transition;
  await runNavigation(request.current, () => ({ kind: "list" }), () => true, (destination) => {
    transition = applyNavigationDestination(destination, foregroundActions(state, "list"), { loadedList: true });
  }, () => assert.fail("loaded list"));
  assert.equal(transition.closeTerminal, false);
  assert.equal(state.terminal, true);
  assert.equal(state.panel, "lists");
});

test("every repeated selection gets a new request", () => {
  const requests = navigationRequests();
  const first = requests.begin();
  const second = requests.begin();
  assert.equal(first.request, 1);
  assert.equal(second.request, 2);
  assert.equal(first.current(), false);
  assert.equal(second.current(), true);
});

test("an explicit Chat selection wins against a delayed checklist read", async () => {
  const requests = navigationRequests();
  const checklist = Promise.withResolvers();
  const listRequest = requests.begin();
  const visible = [];
  const pending = runNavigation(listRequest.current,
    () => resolveExactDestination({ kind: "list", id: "checklist" }, { ...reader(), item: () => checklist.promise }, listRequest.current),
    () => true, (target) => visible.push(target.id), () => assert.fail("superseded lookup"));
  const chatRequest = requests.begin();
  await runNavigation(chatRequest.current, () => ({ id: "channel" }), () => true, (target) => visible.push(target.id), () => assert.fail("existing channel"));
  checklist.resolve(item("checklist", "list"));
  await pending;
  assert.deepEqual(visible, ["channel"]);
});

test("cancelling invalidates the pending request", () => {
  const requests = navigationRequests();
  const pending = requests.begin();
  assert.equal(requests.current(pending.request), true);
  requests.cancel();
  assert.equal(pending.current(), false);
  assert.equal(requests.current(pending.request), false);
});

test("an exact uppercase team id resolves to its canonical id", async () => {
  const requests = navigationRequests();
  const request = requests.begin();
  const resolved = await resolveExactDestination(
    { kind: "team", id: "AAAAAAAA-BBBB-CCCC-DDDD-EEEEEEEEEEEE" },
    { ...reader(), team: async () => ({ id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee" }) },
    request.current,
  );
  assert.equal(resolved?.id, "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee");
});

test("a query matching only a reply opens its root and targets that exact reply", async () => {
  const rows = [{ id: 18, body: "root" }, { id: 20, reply_to: 18, body: "replyonlycobalt" }];
  const answers = rows.filter(({ body }) => body.includes("replyonlycobalt"));
  assert.deepEqual(answers.map(({ id }) => id), [20]);
  const jump = await resolveMessageJump("launch", answers[0].id, async (channel, id) => {
    assert.equal(channel, "launch");
    assert.equal(id, 20);
    return rows;
  });
  assert.deepEqual(jump, { thread: { root: 18, reply: 20 } });
});

test("a top-level message outside loaded history remains the exact target", async () => {
  const message = { id: 18, body: "root" };
  assert.deepEqual(await resolveMessageJump("launch", 18, async () => [message]), { message });
  await assert.rejects(resolveMessageJump("launch", 19, async () => [message]));
});

test("a declined or superseded leave guard keeps the original view and URL", async () => {
  for (const allowed of [false, true]) {
    const requests = navigationRequests();
    const request = requests.begin();
    const guard = Promise.withResolvers();
    const state = { panel: "editing report", overlay: null, interior: null, region: home, board: null, terminal: false, prepared: 0, messageApplied: 0 };
    let url = "?report=draft";
    const pending = runNavigation(request.current, () => ({ kind: "list", id: "checklist" }),
      () => guard.promise, (target) => {
        applyNavigationDestination(target, {
          ...foregroundActions(state, "list"),
          list: (destination) => {
            state.panel = destination.id;
            url = `?list=${destination.id}`;
          },
        });
      }, () => assert.fail("valid checklist"));
    await Promise.resolve();
    if (allowed) requests.begin();
    guard.resolve(allowed);
    await pending;
    assert.equal(state.panel, "editing report");
    assert.equal(url, "?report=draft");
  }
});

test("closing nested window layers restores their most recent foreground order", () => {
  const open = { terminal: true, agent: true, chat: true };
  const order = raiseWindowLayer(raiseWindowLayer(["terminal", "agent", "chat"], "terminal"), "agent");
  assert.equal(foregroundWindowLayer(order, open), "agent");
  assert.equal(foregroundWindowLayer(order, { ...open, agent: false }), "terminal");
  assert.equal(foregroundWindowLayer(order, { ...open, agent: false, terminal: false }), "chat");
  assert.equal(foregroundWindowLayer(order, { terminal: false, agent: false, chat: false }), undefined);
});

test("an exact reply focus is consumed once and the same reply may be selected again", () => {
  const last = { current: undefined };
  assert.equal(consumeMessageFocus(last, 2), true);
  assert.equal(consumeMessageFocus(last, 2), false);
  assert.equal(consumeMessageFocus(last, 3), true);
  assert.equal(consumeMessageFocus(last, 3), false);
});

test("a mounted pick takes over before the missing record lookup resolves", async () => {
  const requests = navigationRequests();
  const missing = Promise.withResolvers();
  const first = requests.begin();
  const shown = [];
  const pending = runNavigation(first.current, () => missing.promise, () => true, (id) => shown.push(id), () => {});
  const pick = requests.begin();
  await runNavigation(pick.current, () => "already-loaded", () => true, (id) => shown.push(id), () => {});
  assert.deepEqual(shown, ["already-loaded"]);
  missing.resolve("late-record");
  await pending;
  assert.deepEqual(shown, ["already-loaded"]);
});

test("current navigation failures carry their error into a retry and stale failures stay quiet", async () => {
  const requests = navigationRequests();
  const transient = Object.assign(new Error("later"), { status: 503 });
  let attempts = 0;
  let retry;
  const attempt = async (request) => runNavigation(request.current, async () => {
    attempts += 1;
    if (attempts === 1) throw transient;
    return "workspace";
  }, () => true, (destination) => assert.equal(destination, "workspace"), (error) => {
    assert.equal(error, transient);
    retry = () => attempt(request);
  });
  const current = requests.begin();
  await attempt(current);
  assert.equal(typeof retry, "function");
  await retry();
  assert.equal(attempts, 2);

  const delayed = Promise.withResolvers();
  const stale = requests.begin();
  let handled = false;
  const pending = runNavigation(stale.current, () => delayed.promise, () => true, () => assert.fail("failed lookup"), () => { handled = true; });
  requests.begin();
  delayed.reject(Object.assign(new Error("later"), { status: 503 }));
  await pending;
  assert.equal(handled, false);
});

test("workspace navigation reserves missing links for 404 and guards transient retries", () => {
  const source = readFileSync(new URL("../components/world/shell/navigation-store.ts", import.meta.url), "utf8");
  const reports = readFileSync(new URL("../components/world/reports-ui.tsx", import.meta.url), "utf8");
  assert.match(source, /error instanceof ReportError && error\.status === 404/);
  assert.match(source, /onClick: \(\) => \{\s+if \(request\.current\(\)\) void navigateRef\.current\(target\);/);
  assert.match(reports, /error instanceof ReportError && error\.status === 404\) missing\(\);\s+else setPanelFailure\(\{ kind: "link"/);
});

test("workspace request IDs remain secure on plain HTTP origins", () => {
  const reports = readFileSync(new URL("./reports.ts", import.meta.url), "utf8");
  assert.match(reports, /crypto\.getRandomValues\(bytes\)/);
  assert.match(reports, /new Uint8Array\(16\)[\s\S]*randomValues\(bytes\)[\s\S]*bytes\[6\] = \(bytes\[6\] & 0x0f\) \| 0x40[\s\S]*bytes\[8\] = \(bytes\[8\] & 0x3f\) \| 0x80/);
});

test("workspace creation keeps one compatible request id until a response arrives", () => {
  const source = readFileSync(new URL("../components/world/reports-ui.tsx", import.meta.url), "utf8");
  assert.match(source, /if \(!retry \|\| !workspaceCreationRef\.current\) \{[\s\S]*request_id: secureRequestId\(\),[\s\S]*\}\s+const saved = await reportsApi\.create\(workspaceCreationRef\.current\);\s+workspaceCreationRef\.current = null;/);
  assert.match(source, /failure\.kind === "workspace"[\s\S]*newWorkspace\(true\)/);
});

test("workspace collections page fully and expose one feedback state", () => {
  const source = readFileSync(new URL("../components/world/reports-ui.tsx", import.meta.url), "utf8");
  assert.match(source, /for \(let offset = 0; ; offset \+= REPORT_PAGE\)[\s\S]*limit: REPORT_PAGE, offset[\s\S]*if \(!current\(\)\) return null[\s\S]*seen\.has\(report\.id\)[\s\S]*page\.length < REPORT_PAGE \|\| added === 0/);
  assert.match(source, /reports && current\(\) && setAll/);
  assert.match(source, /const loadSearch = useCallback[\s\S]*searchRequests\.begin\(\)[\s\S]*queryRef\.current\.trim\(\) !== q \|\| scopeKeyRef\.current !== targetScopeKey[\s\S]*window\.clearTimeout\(timeout\)[\s\S]*searchRequests\.begin\(\)/);
  assert.match(source, /const loadAll = useCallback[\s\S]*listRequests\.begin\(\)[\s\S]*loadSearch\(0\)[\s\S]*readReportCollection/);
  assert.match(source, /const libraryCollapsed = readerOpen \? !readerLibrary : libraryHidden;[\s\S]*const libraryShut = libraryCollapsed \|\| \(libraryEmpty && !readerOpen\)[\s\S]*libraryShut && !workspaceMode \? "@2xl:invisible[\s\S]*\(workspaceMode \? workspaceList : !libraryShut\)/);
  assert.match(source, /!query\.trim\(\) && all === null && !listError \?[\s\S]*: !query\.trim\(\) && listError \?[\s\S]*: query\.trim\(\) && searchError \?[\s\S]*: query\.trim\(\) && searchPending \?/);
  assert.match(source, /query\.trim\(\) \? searchSettled : all !== null[\s\S]*shown\.length === 0/);
  assert.match(source, /!selected && query\.trim\(\) \?[\s\S]*searchError \?[\s\S]*searchPending \?[\s\S]*: !selected && all === null && !listError && lastLibraryEmpty\[collection\] !== true \?[\s\S]*: !selected && all === null && listError \?/);
});

test("report link catalogs load on demand and visible report switches resolve first", () => {
  const source = readFileSync(new URL("../components/world/reports-ui.tsx", import.meta.url), "utf8");
  assert.match(source, /const linkCandidatesNeeded = collection === "reports"[\s\S]*editing \|\| \(revision\?\.body \?\? detail\?\.report\.body \?\? ""\)\.includes\("\[\["\)[\s\S]*detail\?\.report\.kind === "canvas"/);
  assert.match(source, /if \(!linkCandidatesNeeded\) \{[\s\S]*linkRequests\.begin\(\)[\s\S]*return;[\s\S]*loadLinkCandidates\(\)/);
  assert.match(source, /clearCollection\(target\);[\s\S]*if \(linkCandidatesNeededRef\.current\) loadLinkCandidates\(\)/);
  assert.match(source, /const initialDetail = selection\.detail && selection\.id === selection\.detail\.report\.id[\s\S]*selection\.detail\.report\.kind === "doc"[\s\S]*useState<ReportDetail \| null>\(\(\) => initialDetail\)/);
  assert.match(source, /const replacingReport = !editing && collection === "reports"[\s\S]*selection\.id !== detail\.report\.id[\s\S]*loaded: selection\.loaded \?\? Boolean\(selection\.id && !replacingReport\)/);
});

test("missing workspace wiki links navigate to a report draft", () => {
  const source = readFileSync(new URL("../components/world/reports-ui.tsx", import.meta.url), "utf8");
  const types = readFileSync(new URL("../components/world/shell/types.ts", import.meta.url), "utf8");
  const navStore = readFileSync(new URL("../components/world/shell/navigation-store.ts", import.meta.url), "utf8");
  assert.match(source, /requestSelection\(\{ id: null, collection: "reports", draft: \{ title, folder:/);
  assert.match(types, /type ReportTarget = \{[\s\S]*draft\?: \{ title: string; folder: string \}/);
  assert.match(navStore, /setReports\(\{[\s\S]*draft: destination\.draft/);
});

test("Cmd+K search matches typos and ranks exact > prefix > substring > typo", () => {
  assert.equal(damerauLevenshtein("homw", "home", 1), 1);
  assert.equal(damerauLevenshtein("hmoe", "home", 1), 1);
  assert.equal(damerauLevenshtein("schdule", "schedule", 2), 1);
  assert.equal(damerauLevenshtein("wrksapce", "workspace", 2), 2);
  assert.ok(damerauLevenshtein("zzzz", "home", 1) > 1);

  const homeKw = ["Open Home", "home start dashboard overview today"];
  const exact = paletteScore("action:home", "home", homeKw);
  const prefix = paletteScore("action:home", "hom", homeKw);
  const substring = paletteScore("action:home", "ome", homeKw);
  const typo = paletteScore("action:home", "homw", homeKw);
  const transposition = paletteScore("action:home", "hmoe", homeKw);
  assert.ok(exact > prefix && prefix > substring && substring > typo && typo > 0);
  assert.ok(transposition > 0 && transposition < substring);
  assert.equal(paletteScore("action:home", "zzzz", homeKw), 0);

  const schedKw = ["Schedules and routines", "cron heartbeat timers clock tower"];
  const schedExact = paletteScore("action:schedules", "schedules", schedKw);
  const schedPrefix = paletteScore("action:schedules", "sched", schedKw);
  const schedSub = paletteScore("action:schedules", "chedule", schedKw);
  const schedTypo = paletteScore("action:schedules", "schdule", schedKw);
  assert.ok(schedExact > schedPrefix && schedPrefix > schedSub && schedSub > schedTypo && schedTypo > 0);

  const workspaceKw = ["Open workspaces", "workspace canvas board live cursors"];
  assert.ok(paletteScore("action:workspace", "wrksapce", workspaceKw) > 0);

  const agentKw = ["Priya", "priya", "coordinator", "lead"];
  const agentExact = paletteScore("agent:1", "priya", agentKw);
  const agentPrefix = paletteScore("agent:1", "pri", agentKw);
  const agentSub = paletteScore("agent:1", "iya", agentKw);
  const agentTypo = paletteScore("agent:1", "pirya", agentKw);
  assert.ok(agentExact > agentPrefix && agentPrefix > agentSub && agentSub > agentTypo && agentTypo > 0);

  assert.ok(termsScore(words("homw"), words("home")) > 0);
  assert.ok(termsScore(words("schdule"), words("schedules")) > 0);
  assert.equal(termsScore(words("xyzzy"), words("schedules")), 0);
});
