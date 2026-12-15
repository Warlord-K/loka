import { test } from "node:test";
import assert from "node:assert/strict";
import {
  FACTORY_RESET_CONNECTIONS_LABEL,
  FACTORY_RESET_WORD,
  buildFactoryResetPayload,
  canConfirmFactoryReset,
  factoryResetWorkspace,
  initialFactoryResetState,
  shouldRunLocalDesktopReset,
} from "./factory-reset.ts";

test("factory reset modal defaults wipeConnectionsAndKeys toggle to OFF", () => {
  const state = initialFactoryResetState();
  assert.equal(state.open, false);
  assert.equal(state.typed, "");
  assert.equal(state.wipeConnectionsAndKeys, false);
  assert.equal(state.busy, false);
  assert.equal(state.error, null);
  assert.match(FACTORY_RESET_CONNECTIONS_LABEL, /API keys and connected accounts/);
});

test("factory reset requires exact RESET confirmation and blocks while busy", () => {
  assert.equal(canConfirmFactoryReset("", false), false);
  assert.equal(canConfirmFactoryReset("reset", false), false);
  assert.equal(canConfirmFactoryReset("RESET ", false), false);
  assert.equal(canConfirmFactoryReset("DELETE", false), false);
  assert.equal(canConfirmFactoryReset(FACTORY_RESET_WORD, true), false);
  assert.equal(canConfirmFactoryReset(FACTORY_RESET_WORD, false), true);
});

test("factory reset payload includes exact confirm and boolean toggle", () => {
  assert.deepEqual(buildFactoryResetPayload("RESET", false), {
    confirm: "RESET",
    wipe_connections_and_keys: false,
  });
  assert.deepEqual(buildFactoryResetPayload("RESET", true), {
    confirm: "RESET",
    wipe_connections_and_keys: true,
  });
});

test("factoryResetWorkspace sends POST /api/world/factory-reset with expected payload and handles errors", async () => {
  const calls = [];
  const fakeFetch = async (url, init) => {
    calls.push({ url, method: init.method, body: JSON.parse(init.body) });
    return {
      ok: true,
      status: 200,
      async json() {
        return {
          reset: true,
          org_id: "org-1",
          agents_removed: 2,
          runs_stopped: 1,
          wipe_connections_and_keys: true,
        };
      },
    };
  };

  const result = await factoryResetWorkspace(true, fakeFetch);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, "/api/world/factory-reset");
  assert.equal(calls[0].method, "POST");
  assert.deepEqual(calls[0].body, { confirm: "RESET", wipe_connections_and_keys: true });
  assert.equal(result.reset, true);
  assert.equal(result.wipe_connections_and_keys, true);

  const failingFetch = async () => ({
    ok: false,
    status: 403,
    async json() {
      return { error: "Only the workspace owner can run a factory reset." };
    },
  });
  await assert.rejects(
    () => factoryResetWorkspace(false, failingFetch),
    /Only the workspace owner can run a factory reset\./,
  );
});

test("shouldRunLocalDesktopReset runs only for the acting user and fails closed for other org members", () => {
  assert.equal(
    shouldRunLocalDesktopReset({ actor_user_id: "owner-1", payload: { actor_user_id: "owner-1" } }, "owner-1"),
    true,
  );
  assert.equal(
    shouldRunLocalDesktopReset({ actor_user_id: null, payload: { actor_user_id: "owner-1" } }, "owner-1"),
    true,
  );
  assert.equal(
    shouldRunLocalDesktopReset({ actor_user_id: "owner-1", payload: { actor_user_id: "owner-1" } }, "member-2"),
    false,
  );
  assert.equal(
    shouldRunLocalDesktopReset({ actor_user_id: "owner-1", payload: {} }, null),
    false,
  );
  assert.equal(
    shouldRunLocalDesktopReset({ actor_user_id: null, payload: {} }, "owner-1"),
    false,
  );
});
