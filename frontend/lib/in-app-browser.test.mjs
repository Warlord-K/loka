import { test } from "node:test";
import assert from "node:assert/strict";
import { addPane, addressFor, addressParts, canGoBack, canGoForward, freshHistory, landHistory, loadRecent, rememberRecent, stepHistory, browserShowFrom, handOffMessage, pageQuote, paneTitle, shownPanes, BROWSER_HOME, browserLastKey, crewChannelName, DEFAULT_PROFILE, loadPanes, loadProfiles, paneLastKey, saveProfiles } from "./in-app-browser.ts";

test("addresses become pages, anything else becomes a search", () => {
  assert.equal(addressFor("example.com/docs"), "https://example.com/docs");
  assert.equal(addressFor("localhost:3000"), "http://localhost:3000");
  assert.equal(addressFor("https://a.b/c"), "https://a.b/c");
  assert.equal(addressFor("longest collatz chain"), `${BROWSER_HOME}/?q=longest%20collatz%20chain`);
  assert.equal(addressFor("   "), null);
});

test("the personal profile always exists and profiles stay short and unique", () => {
  assert.deepEqual(loadProfiles(null), [DEFAULT_PROFILE]);
  assert.deepEqual(loadProfiles("not json"), [DEFAULT_PROFILE]);
  assert.deepEqual(loadProfiles(JSON.stringify(["Work", " Work ", "", "x".repeat(41), 3])), [DEFAULT_PROFILE, "Work"]);
  assert.equal(saveProfiles(["Work", "Personal", "Work"]), JSON.stringify([DEFAULT_PROFILE, "Work"]));
});

test("each profile keeps its own last page", () => {
  assert.equal(browserLastKey("Personal"), "world.browser.last.Personal");
  assert.equal(browserLastKey("Client / Work"), "world.browser.last.Client%20%2F%20Work");
  assert.notEqual(browserLastKey("Personal"), browserLastKey("Work"));
});

test("panes keep their slots, drop broken entries and never exceed four", () => {
  const profiles = [DEFAULT_PROFILE, "Work"];
  assert.deepEqual(loadPanes(null, profiles, "Work"), [{ slot: 0, kind: "web", profile: "Work" }]);
  assert.deepEqual(loadPanes("nope", profiles, "Gone"), [{ slot: 0, kind: "web", profile: DEFAULT_PROFILE }]);
  const raw = JSON.stringify([
    { slot: 2, kind: "agent", agent: "a1" },
    { slot: 2, kind: "web", profile: "Work" },
    { slot: 0, kind: "web", profile: "Deleted" },
    { slot: 9, kind: "web", profile: "Work" },
    { slot: 1, kind: "web", profile: "Work" },
  ]);
  assert.deepEqual(loadPanes(raw, profiles, DEFAULT_PROFILE), [{ slot: 2, kind: "agent", agent: "a1" }, { slot: 1, kind: "web", profile: "Work" }]);
  let panes = loadPanes(null, profiles, DEFAULT_PROFILE);
  for (let i = 0; i < 6; i += 1) panes = addPane(panes, "Work");
  assert.deepEqual(panes.map((p) => p.slot), [0, 1, 2, 3]);
  assert.deepEqual(addPane([{ slot: 1, kind: "web", profile: "Work" }], DEFAULT_PROFILE).map((p) => p.slot), [1, 0]);
});

test("each pane remembers its own page and the first keeps the old key", () => {
  assert.equal(paneLastKey("Work", 0), browserLastKey("Work"));
  assert.notEqual(paneLastKey("Work", 1), paneLastKey("Work", 2));
});

test("a crew channel is named after its agents", () => {
  assert.equal(crewChannelName(["Ada", "bo", "Ada"]), "browse-ada-bo");
  assert.equal(crewChannelName(["Ünï"]), "browse-n");
  assert.equal(crewChannelName([]), "browse-crew");
});

test("a pane keeps a short plain name", () => {
  const raw = JSON.stringify([{ slot: 0, kind: "agent", agent: "a1", title: "  Ada   pricing  " }, { slot: 1, kind: "web", profile: "Personal", title: "   " }]);
  assert.deepEqual(loadPanes(raw, [DEFAULT_PROFILE], DEFAULT_PROFILE), [{ slot: 0, kind: "agent", agent: "a1", title: "Ada pricing" }, { slot: 1, kind: "web", profile: "Personal" }]);
  assert.equal(paneTitle("x".repeat(50))?.length, 40);
  assert.equal(paneTitle(7), undefined);
});

test("an agent's show request becomes agent panes and ignores junk", () => {
  const show = browserShowFrom(7, { panes: [{ agent: "a1", title: " pricing " }, { agent: "" }, "x", { agent: "a2" }, { agent: "a3" }, { agent: "a4" }, { agent: "a5" }], logins: " Work ", by: "Priya" });
  assert.deepEqual(show, { id: 7, panes: [{ agent: "a1", title: "pricing" }, { agent: "a2" }, { agent: "a3" }, { agent: "a4" }], logins: "Work", by: "Priya" });
  assert.deepEqual(shownPanes(show).map((p) => [p.slot, p.kind, p.title]), [[0, "agent", "pricing"], [1, "agent", undefined], [2, "agent", undefined], [3, "agent", undefined]]);
  assert.equal(browserShowFrom(1, { panes: [] }), null);
  assert.equal(browserShowFrom(1, { panes: [{ agent: "a1" }], logins: 3 }).logins, null);
});

test("a page becomes a quote with its address first and a hand-off names the page", () => {
  const quote = pageQuote({ url: "https://shop.example/cart", title: "Cart", selection: "", text: "Total 42" });
  assert.equal(quote.label, "Cart");
  assert.equal(quote.text, "Total 42");
  assert.ok(quote.context.startsWith("Page: https://shop.example/cart\nCart"));
  assert.equal(pageQuote({ url: "https://a.b/x", title: "", selection: " picked ", text: "" }).text, "picked");
  assert.equal(pageQuote({ url: "https://a.b/x", title: "", selection: "", text: "" }).label, "a.b");
  const message = handOffMessage(" buy it ", "https://shop.example/cart", "Personal", true);
  assert.ok(message.includes("open https://shop.example/cart") && message.includes("buy it") && message.includes("my Personal logins"));
  assert.ok(handOffMessage("", "https://a.b", "Work", false).includes("Carry on from where I am."));
});

test("back and forward follow the pages a pane really visited", () => {
  let h = freshHistory("https://a.dev/", true);
  assert.equal(canGoBack(h), false);
  h = landHistory(h, "https://b.dev/");
  h = landHistory(h, "https://c.dev/");
  assert.equal(canGoBack(h), true);
  assert.equal(canGoForward(h), false);
  h = landHistory(stepHistory(h, "back"), "https://b.dev/");
  assert.equal(canGoForward(h), true);
  h = landHistory(h, "https://d.dev/");
  assert.equal(canGoForward(h), false);
  assert.deepEqual(h.stack, ["https://a.dev/", "https://b.dev/", "https://d.dev/"]);
  h = landHistory(stepHistory(h, "reload"), "https://d.dev/");
  assert.equal(h.at, 2);
});

test("a resumed page with unknown history keeps back available", () => {
  const h = freshHistory("https://a.dev/", false);
  assert.equal(canGoBack(h), true);
  const back = landHistory(stepHistory(h, "back"), "https://z.dev/");
  assert.equal(back.at, 0);
  assert.equal(canGoBack(back), true);
  assert.equal(canGoForward(back), true);
});

test("the address splits into a secure mark, a host and the rest", () => {
  assert.deepEqual(addressParts("https://www.github.com/loka/world?tab=1"), { secure: true, host: "github.com", rest: "/loka/world?tab=1" });
  assert.deepEqual(addressParts("http://example.com/"), { secure: false, host: "example.com", rest: "" });
  assert.equal(addressParts("javascript:alert(1)"), null);
});

test("recent sites keep one page per host, newest first", () => {
  let list = rememberRecent([], "https://a.dev/1");
  list = rememberRecent(list, "https://b.dev/");
  list = rememberRecent(list, "https://a.dev/2");
  assert.deepEqual(list, ["https://a.dev/2", "https://b.dev/"]);
  assert.deepEqual(loadRecent('["https://x.dev/", 3, "file:///etc"]'), ["https://x.dev/"]);
  assert.deepEqual(loadRecent("nope"), []);
});
