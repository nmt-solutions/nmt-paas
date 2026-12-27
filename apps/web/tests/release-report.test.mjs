import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { releaseDecision, reportRelease } from "../scripts/release-report.mjs";
import {
  productionSettingsBlockers,
  productionSettingsReport,
} from "../src/services/production-readiness.ts";

const open = {
  publicWorkloads: true,
  configuration: [],
  workloads: [],
};

test("only an explicitly closed automatic release can pause", () => {
  const closed = {
    ...open,
    publicWorkloads: false,
    workloads: ["Customer workloads are closed.", "Missing measured hardware."],
  };
  assert.equal(releaseDecision(closed, "push"), "paused");
  assert.equal(releaseDecision(closed, "workflow_dispatch"), "blocked");
  assert.equal(releaseDecision(closed, "unknown"), "blocked");
  assert.equal(
    releaseDecision({ ...open, publicWorkloads: false }, "push"),
    "paused",
  );
  assert.equal(
    releaseDecision({ ...open, publicWorkloads: undefined }, "push"),
    "blocked",
  );
  assert.equal(
    releaseDecision({ ...open, publicWorkloads: "false" }, "push"),
    "blocked",
  );
  assert.equal(
    releaseDecision(
      { ...closed, configuration: ["Invalid settings."] },
      "push",
    ),
    "blocked",
  );
});

test("an open release needs every check before it can request approval", () => {
  for (const event of ["push", "workflow_dispatch"]) {
    assert.equal(releaseDecision(open, event), "ready");
    for (const category of ["configuration", "workloads"]) {
      const incomplete = { ...open, [category]: ["Missing evidence."] };
      assert.equal(releaseDecision(incomplete, event), "blocked");
    }
  }
  assert.equal(releaseDecision(open, "unknown"), "blocked");
});

test("GitHub reports the same blockers as the strict production check", () => {
  const report = productionSettingsReport();
  assert.deepEqual(
    [...report.configuration, ...report.workloads],
    productionSettingsBlockers(),
  );
});

test("the Actions output only authorizes a ready revision", (t) => {
  const directory = mkdtempSync(join(tmpdir(), "nmt-readiness-"));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  t.mock.method(console, "log", () => {});
  t.mock.method(console, "error", () => {});
  const closed = {
    ...open,
    publicWorkloads: false,
    outgoingMail: false,
    workloads: ["Missing hardware."],
  };
  for (const [event, settings, expected] of [
    ["push", closed, "paused"],
    ["workflow_dispatch", closed, "blocked"],
    ["push", open, "ready"],
  ]) {
    const output = join(directory, expected);
    const summary = output + ".md";
    assert.equal(reportRelease(settings, event, summary, output), expected);
    assert.equal(readFileSync(output, "utf8"), "state=" + expected + "\n");
    const text = readFileSync(summary, "utf8");
    if (expected === "ready") {
      assert.match(text, /ready for approval/);
      assert.doesNotMatch(text, /Outgoing mail is paused/);
    } else {
      assert.match(text, /No migrations or deployments ran/);
      assert.match(text, /Missing hardware/);
      assert.match(text, /Outgoing mail is paused/);
      assert.match(text, /signed test receipt/);
    }
  }
});
