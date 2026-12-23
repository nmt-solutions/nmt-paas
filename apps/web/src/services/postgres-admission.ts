import "server-only";
import * as Context from "effect/Context";
import activation from "../config/activation.json";
import review from "../config/postgresql.json";
import { catalog } from "./platform-catalog";

const required = [
  "P02",
  "P03",
  "P04",
  "P07",
  "P08",
  "P09",
  "P11",
  "P12",
  "P13",
  "P15",
];

export function approvedPostgres(settings: {
  enabled: boolean;
  image: string;
  passed: readonly string[];
}) {
  return (
    settings.enabled &&
    catalog.runtime.postgresql === "18.6" &&
    /^sha256:(?!0{64})[a-f0-9]{64}$/.test(settings.image) &&
    required.every((gate) => settings.passed.includes(gate))
  );
}

export const postgresEnabled =
  activation.publicWorkloads && approvedPostgres(review);

export const PostgresAdmission = Context.Reference<{ image: string } | null>(
  "web/services/PostgresAdmission",
  {
    defaultValue: () => (postgresEnabled ? { image: review.image } : null),
  },
);
