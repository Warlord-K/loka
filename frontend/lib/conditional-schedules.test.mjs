import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { scheduleTargetText, summarizeCondition, wakeGateLine } from "./conditional-schedules.ts";

describe("conditional schedule payload contract", () => {
  it("parses Rust-serialized CheckConfig with source tag for http and tool schedules", () => {
    const httpPayload = JSON.parse(
      '{"kind":"http","check_config":{"source":"http","url":"https://status.example.com/health","method":"GET","headers":{"Authorization":"Bearer ${secret:API_KEY}"},"timeout_secs":15}}'
    );
    assert.equal(scheduleTargetText(httpPayload), "GET https://status.example.com/health");

    const mcpToolPayload = JSON.parse(
      '{"kind":"tool","check_config":{"source":"tool","tool_name":"canary_status","tool_args":{"env":"prod"},"mcp_server":"fal2d2","timeout_secs":30}}'
    );
    assert.equal(scheduleTargetText(mcpToolPayload), "fal2d2/canary_status");

    const worldToolPayload = JSON.parse(
      '{"kind":"tool","check_config":{"source":"tool","tool_name":"list_tasks","tool_args":{},"timeout_secs":30}}'
    );
    assert.equal(scheduleTargetText(worldToolPayload), "list_tasks");

    const scriptPayload = JSON.parse(
      '{"kind":"script","script":{"command":"df -h /","timeout_secs":60}}'
    );
    assert.equal(scheduleTargetText(scriptPayload), "df -h /");
  });

  it("summarizes nested boolean conditions and defaults cleanly", () => {
    const nested = JSON.parse(
      '{"type":"all","conditions":[{"type":"status_code","op":"eq","value":200},{"type":"not","condition":{"type":"starts_with","value":"OK"}}]}'
    );
    assert.equal(summarizeCondition(nested, "http"), 'HTTP status eq 200 AND NOT (starts with "OK")');
    assert.equal(summarizeCondition(null, "http"), "HTTP status >= 400 or output changes");
    assert.equal(summarizeCondition(null, "tool"), "output changes");
    assert.equal(summarizeCondition(null, "script"), "exit code != 0 or output changes");
    assert.equal(summarizeCondition({ type: "exit_code", value: 0 }, "script"), "exit code == 0");
    assert.equal(summarizeCondition({ type: "exit_code", value: 2 }, "script"), "exit code == 2");
  });
});

describe("watch and feed wake lines", () => {
  it("says every event without a condition and counts events against wakes", () => {
    assert.equal(wakeGateLine({}), "Wakes on every event");
    assert.equal(
      wakeGateLine({ condition: { type: "contains", value: "down" }, notify_mode: "on_transition", cooldown_minutes: 30, events_received: 12, wakes_triggered: 1 }),
      'Wakes when contains "down" · only when it starts matching · at most once every 30 min · 12 events, 1 wake'
    );
  });
});
