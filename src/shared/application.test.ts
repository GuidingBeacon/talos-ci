import test from "node:test";
import assert from "node:assert/strict";
import { formatApplicationVersion } from "./version.mjs";
import { isApplicationVersion } from "./application.js";

test("application versions use zero-padded month.day.year-hour-minute in fixed PST", () => {
  assert.equal(formatApplicationVersion(new Date("2026-11-12T17:05:59Z")), "11.12.2026-09-05");
  assert.equal(formatApplicationVersion(new Date("2026-01-01T08:00:00Z")), "01.01.2026-00-00");
  assert.equal(formatApplicationVersion(new Date("2026-01-01T07:59:59Z")), "12.31.2025-23-59");
  assert.equal(formatApplicationVersion(new Date("2024-03-01T07:05:00Z")), "02.29.2024-23-05");
});

test("PST stays UTC minus eight in summer and is independent of the host timezone", () => {
  const original = process.env.TZ;
  try {
    for (const timezone of ["UTC", "America/Los_Angeles", "Asia/Tokyo"]) {
      process.env.TZ = timezone;
      assert.equal(formatApplicationVersion(new Date("2026-07-04T16:09:00Z")), "07.04.2026-08-09");
    }
  } finally { if (original === undefined) delete process.env.TZ; else process.env.TZ = original; }
});

test("versions omit seconds and reject invalid dates", () => {
  assert.equal(formatApplicationVersion(new Date("2026-11-12T17:05:00Z")), formatApplicationVersion(new Date("2026-11-12T17:05:59Z")));
  assert.throws(() => formatApplicationVersion(new Date("invalid")), RangeError);
});

test("version-check payloads require a PST version and unique build/process identifiers", () => {
  const payload = { version: "11.12.2026-09-05", timezone: "PST", buildId: "build-one", instanceId: "process-one" };
  assert.equal(isApplicationVersion(payload), true);
  assert.equal(isApplicationVersion({ ...payload, buildId: "build-two" }), true, "build IDs distinguish releases built in the same minute");
  for (const value of [null, {}, { ...payload, version: "development" }, { ...payload, version: "11.12.2026-24-00" }, { ...payload, version: "13.01.2026-00-00" }, { ...payload, timezone: "PDT" }, { ...payload, buildId: "" }, { ...payload, instanceId: "" }]) assert.equal(isApplicationVersion(value), false);
});
