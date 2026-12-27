import "server-only";
import type {
  Execution,
  PostgresRange,
  ServiceHardware,
} from "@repo/database/schema";
import { postgresSizes, type ProfileHost } from "./hardware-profiles";
import { ProjectUnavailable } from "./project-definitions";
import { SizeUnavailable } from "./service-hardware";

export type SizeChoice = { cu: number } | { range: PostgresRange };
export type ResizeSelection = {
  environmentId: string;
  executionId: string;
  version: number;
  choice: SizeChoice | { load: "up" | "down" };
};

export function eligibleRange(
  sizes: ReturnType<typeof postgresSizes>,
  range: PostgresRange,
) {
  const first = sizes.find((size) => size.cu === range.min);
  if (!first?.maxima.includes(range.max)) throw new SizeUnavailable();
  return sizes.filter((size) => size.cu >= range.min && size.cu <= range.max);
}

// Only a current broker observation can request a step. Owner commands
// instead keep the running size when it already fits the new policy.
export function resolvePostgresSize(
  run: Execution,
  current: ServiceHardware,
  plan: string,
  evidence: unknown,
  selection: ResizeSelection,
  host: ProfileHost,
) {
  if ((run.postgresSizeVersion ?? 0) !== selection.version)
    throw new ProjectUnavailable();
  const sizes = postgresSizes(plan, current, evidence, host);
  const choice = selection.choice;
  if ("cu" in choice) {
    const fixed = sizes.find((size) => size.cu === choice.cu);
    if (!fixed) throw new SizeUnavailable();
    return { hardware: fixed.hardware, candidates: [fixed], range: undefined };
  }
  const range = "load" in choice ? run.postgresRange : choice.range;
  if (!range) throw new SizeUnavailable();
  const candidates = eligibleRange(sizes, range);
  const cu = current.milliCu / 1000;
  let target = candidates.find(
    (size) => size.cu === Math.max(range.min, Math.min(range.max, cu)),
  );
  if ("load" in choice) {
    const index = candidates.findIndex((size) => size.cu === cu);
    if (index < 0 || choice.load !== run.postgresLoad)
      throw new ProjectUnavailable();
    target = candidates[index + (choice.load === "up" ? 1 : -1)];
  }
  if (!target) throw new SizeUnavailable();
  return { hardware: target.hardware, candidates, range };
}
