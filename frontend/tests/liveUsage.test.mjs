import assert from "node:assert/strict";
import { test } from "node:test";
import { liveUsage } from "../src/chat/liveUsage.js";
import { DEFAULT_VOICE_ENGINE, voiceEngines } from "../src/chat/voiceEngines.js";

const connection = { provider_name: "Reading", idle_timeout_s: 30 };
const report = (usage) => ({ type: "session.usage.updated", usage });

test("Live is the new default and the advertised engines bound the choice", () => {
  assert.equal(DEFAULT_VOICE_ENGINE, "live");
  assert.deepEqual(voiceEngines({ voice_engines: ["live", "realtime", "other"] }), ["live", "realtime"]);
  assert.deepEqual(voiceEngines({ realtime: true }), ["realtime"]);
  assert.deepEqual(voiceEngines({ realtime: true, voice_engines: [] }), []);
  assert.deepEqual(voiceEngines(null), []);
});

test("Live starts in standby, counts unused startup credit once and follows actual wake events", () => {
  const m = liveUsage(connection, 1000);
  assert.deepEqual(m.sample(1000), {
    provider: "Reading", elapsed: 0, standby: true, active: 15, paused: 0, cost: 0.0125,
  });
  const first = report({ seconds: 15, paused_seconds: 1, active_seconds: 14 });
  m.event(first, 2000);
  m.event(first, 4000);
  assert.equal(m.sample(5000).paused, 4);
  const wake = m.event({ type: "session.resumed" }, 6000);
  assert.deepEqual([wake.standby, wake.active, wake.paused], [false, 10, 5]);
  assert.equal(m.sample(36000).active, 30);
  m.event({ type: "session.paused" }, 36000);
  assert.equal(m.sample(41000).paused, 10);
  m.event({ type: "session.resumed" }, 41000);
  assert.equal(m.sample(71000).active, 60);
});

test("provider totals replace local estimates, ignore duplicate reports and isolate the final receipt", () => {
  const m = liveUsage(connection, 0);
  m.event({ type: "session.resumed" }, 3000);
  const usage = { seconds: 60, active_seconds: 40, paused_seconds: 20 };
  const current = m.event(report(usage), 60000);
  assert.equal(current.cost, 0.04);
  assert.deepEqual(m.event(report(usage), 60000), current);
  assert.equal(m.sample(65000).active, 45);
  m.event({ type: "session.paused" }, 65000);
  assert.equal(m.sample(70000).paused, 25);
  const closed = m.event({ type: "session.closed", usage: { seconds: 69, paused_seconds: 24 } }, 72000);
  assert.deepEqual([closed.active, closed.paused], [45, 24]);
  assert.equal(liveUsage(connection, 72000).sample(72000).elapsed, 0);
});

test("legacy handshakes do not assume standby, and total-only or partial reports still work", () => {
  const m = liveUsage(undefined, 0);
  const current = m.event(report({ seconds: 60 }), 60000);
  assert.deepEqual([current.provider, current.standby, current.cost], ["", false, 0.05]);
  const next = m.event(report({ seconds: 90, active_seconds: 60 }), 90000);
  assert.deepEqual([next.active, next.paused], [60, 30]);
  assert.equal(m.event({ type: "session.closed" }, 90000), undefined);
});

test("bad, stale and unrelated reports cannot change the running estimate", () => {
  const m = liveUsage(connection, 0);
  const good = m.event(report({ seconds: 30, paused_seconds: 10 }), 30000);
  for (const usage of [null, { seconds: -1 }, { seconds: 15 }, { seconds: "50" }, { seconds: 34.1 },
    { seconds: 40, paused_seconds: 41 }, { seconds: 40, active_seconds: -4 },
    { seconds: 40, active_seconds: 15, paused_seconds: 20 }, { seconds: 45, paused_seconds: 8 }]) {
    assert.equal(m.event(report(usage), 30000), undefined);
  }
  assert.equal(m.event({ type: "response.event", usage: { seconds: 50 } }, 30000), undefined);
  assert.deepEqual(m.sample(30000), good);
});
