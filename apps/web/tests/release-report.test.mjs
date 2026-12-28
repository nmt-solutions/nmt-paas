import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { releaseDecision, reportRelease } from "../scripts/release-report.mjs";
import {
  productionBlockers,
  productionConsoleSettingsBlockers,
  productionSettingsBlockers,
  productionSettingsReport,
} from "../src/services/production-readiness.ts";
import activation from "../src/config/activation.json";
import settings from "../src/config/releases.json";
import domains from "../src/config/domains.json";
import postgres from "../src/config/postgresql.json";
import backups from "../src/config/postgres-backups.json";
import email from "../src/config/email.json";

const open = {
  publicWorkloads: true,
  configuration: [],
  workloads: [],
};

test("console approval rejects partial admission, private imports and outgoing mail", (t) => {
  for (const [configuration, closed] of [
    [
      activation,
      { workos: true, publicWorkloads: false, privateImports: false },
    ],
    [
      settings,
      { productionTarget: "console", enabled: false, taskExecution: false },
    ],
    [domains, { verification: false, routing: false, publicIngress: [] }],
    [postgres, { enabled: false }],
    [backups, { enabled: false }],
    [email, { enabled: false }],
  ]) {
    const previous = { ...configuration };
    t.after(() => Object.assign(configuration, previous));
    Object.assign(configuration, closed);
  }
  const report = productionSettingsReport();
  assert.equal(report.target, "console");
  assert.deepEqual(productionConsoleSettingsBlockers(), []);
  assert.ok(report.workloads.includes("Customer workloads are closed."));
  assert.ok(
    productionBlockers({}, "console").some((reason) =>
      reason.includes("WorkOS"),
    ),
  );
  assert.ok(productionBlockers({}).includes("Customer workloads are closed."));
  for (const event of ["push", "workflow_dispatch"]) {
    assert.equal(releaseDecision(report, event), "console");
    assert.equal(
      releaseDecision({ ...report, publicWorkloads: true }, event),
      "blocked",
    );
    assert.equal(
      releaseDecision({ ...report, outgoingMail: true }, event),
      "blocked",
    );
  }
  for (const [configuration, key, next] of [
    [activation, "workos", false],
    [activation, "publicWorkloads", true],
    [activation, "privateImports", true],
    [settings, "enabled", true],
    [settings, "taskExecution", true],
    [domains, "verification", true],
    [domains, "routing", true],
    [domains, "publicIngress", ["app1.example.org"]],
    [postgres, "enabled", true],
    [backups, "enabled", true],
    [email, "enabled", true],
    [settings, "productionTarget", "unknown"],
  ]) {
    const old = configuration[key];
    try {
      configuration[key] = next;
      assert.ok(productionConsoleSettingsBlockers().length, key);
      assert.equal(
        releaseDecision(productionSettingsReport(), "push"),
        "blocked",
        key,
      );
    } finally {
      configuration[key] = old;
    }
  }
  activation.publicWorkloads = true;
  settings.enabled = true;
  settings.taskExecution = true;
  assert.deepEqual(productionConsoleSettingsBlockers(), []);
  for (const event of ["push", "workflow_dispatch"]) {
    assert.equal(releaseDecision(productionSettingsReport(), event), "console");
  }
});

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
    sourceReleases: false,
    taskExecution: false,
    workloads: ["Missing hardware."],
  };
  for (const [event, settings, expected] of [
    ["push", { ...closed, target: "console" }, "console"],
    [
      "push",
      {
        ...closed,
        target: "console",
        publicWorkloads: true,
        sourceReleases: true,
        taskExecution: true,
      },
      "console",
    ],
    ["push", closed, "paused"],
    ["workflow_dispatch", closed, "blocked"],
    ["push", open, "ready"],
  ]) {
    const output = join(directory, expected + "-" + settings.publicWorkloads);
    const summary = output + ".md";
    assert.equal(reportRelease(settings, event, summary, output), expected);
    assert.equal(readFileSync(output, "utf8"), "state=" + expected + "\n");
    const text = readFileSync(summary, "utf8");
    if (expected === "console") {
      if (settings.publicWorkloads) {
        assert.match(text, /releases and tasks enabled/);
        assert.doesNotMatch(text, /Customer workloads remain closed/);
      } else {
        assert.match(text, /Vercel console only/);
        assert.match(text, /Customer workloads remain closed/);
      }
      assert.match(text, /Missing hardware/);
      assert.doesNotMatch(text, /No approval requested/);
    } else if (expected === "ready") {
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
