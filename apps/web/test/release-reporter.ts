import { resolve } from "node:path";
import { parseArgs } from "node:util";
import type { FullConfig, Reporter, Suite } from "@playwright/test/reporter";

// Playwright normally permits a skipped, expected-to-fail or filtered test
// to leave a run green. Release evidence requires actual execution.
export default class ReleaseReporter implements Reporter {
  private projects: Suite[] = [];
  private missing: string[] = [];

  onBegin(config: FullConfig, suite: Suite) {
    this.projects = suite.suites;
    // Playwright prunes projects with no matching cases before onBegin.
    // Only explicit project selection narrows the required batches.
    const { values } = parseArgs({
      options: { project: { type: "string", multiple: true } },
      strict: false,
    });
    const selected = values.project?.filter((name) => typeof name === "string");
    const expected = selected?.length
      ? selected
      : config.projects.map((project) => project.name);
    this.missing = expected.filter(
      (name) => !this.projects.some((suite) => suite.project()?.name === name),
    );
  }

  async onEnd() {
    let complete = this.projects.length > 0 && !this.missing.length;
    for (const name of this.missing) {
      console.error(`Missing release batch: ${name}`);
    }
    for (const suite of this.projects) {
      const project = suite.project()!;
      const required: Record<string, number> = project.metadata.required;
      const tests = suite.allTests();
      for (const [file, minimum] of Object.entries(required)) {
        const path = resolve(project.testDir, file + ".spec.ts");
        const cases = tests.filter((test) => test.location.file === path);
        // Playwright creates a separate TestCase per repetition. A repeated
        // selection must never stand in for a journey removed by a filter.
        const discovered = cases.filter((test) => test.repeatEachIndex === 0);
        if (discovered.length < minimum) {
          console.error(
            `${file} needs ${minimum} cases, found ${discovered.length}`,
          );
          complete = false;
        }
        for (const test of cases) {
          if (
            test.repeatEachIndex !== 0 ||
            test.expectedStatus !== "passed" ||
            test.results.length !== 1 ||
            test.results[0]?.status !== "passed"
          ) {
            console.error(`Unverified in ${file} — ${test.title}`);
            complete = false;
          }
        }
      }
    }
    if (!complete) return { status: "failed" as const };
  }
}
