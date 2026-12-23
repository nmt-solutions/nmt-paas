import "server-only";
import { Resolver } from "node:dns/promises";
import { randomUUID } from "node:crypto";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { database } from "@repo/database";
import { and, eq, isNull, inArray, sql } from "@repo/database/drizzle-orm";
import {
  ProjectServices as services,
  ServiceDomains as domains,
  DomainNames as names,
} from "@repo/database/schema";
import settings from "../config/domains.json";
import activation from "../config/activation.json";
import { customDomain } from "./domain-policy";
import { probePlatformURL } from "./platform-url";
import {
  DefinitionUnavailable,
  lockProject,
  ProjectId,
  ProjectUnavailable,
} from "./project-definitions";

const id = Schema.String.check(Schema.isUUID());
export const DomainService = Schema.Struct({
  projectId: ProjectId,
  serviceId: id,
});
const scope = { ...DomainService.fields, environmentId: id };
export const DomainProbe = Schema.Struct({ ...scope, id });
export const DomainChange = Schema.Union([
  Schema.Struct({
    ...scope,
    action: Schema.Literal("add"),
    domain: Schema.String.check(Schema.isMaxLength(253)),
  }),
  Schema.Struct({
    ...scope,
    action: Schema.Literals(["verify", "remove"]),
    id,
  }),
]);

export class DomainUnavailable extends Schema.TaggedError<DomainUnavailable>()(
  "DomainUnavailable",
  {},
) {}

type Transaction = Parameters<Parameters<typeof database.transaction>[0]>[0];

function ownedDomains<A>(
  ownerId: string,
  input: typeof DomainService.Type & { environmentId?: string },
  run: (tx: Transaction, scope: Scope) => Promise<A>,
) {
  return Effect.tryPromise({
    try: () =>
      database.transaction(async (tx) => {
        const { projectId, serviceId } = input;
        const { environmentId } = await lockProject(tx, ownerId, projectId);
        if (
          input.environmentId !== undefined &&
          input.environmentId !== environmentId
        ) {
          throw new ProjectUnavailable();
        }
        const [service] = await tx
          .select({ id: services.id })
          .from(services)
          .where(
            and(
              eq(services.id, serviceId),
              eq(services.projectId, projectId),
              eq(services.createdBy, ownerId),
              isNull(services.retirement),
              inArray(services.kind, ["frontend", "backend"]),
            ),
          )
          .for("share");
        if (!service) throw new ProjectUnavailable();
        return run(tx, { ownerId, projectId, serviceId, environmentId });
      }),
    catch: (cause) =>
      cause instanceof ProjectUnavailable || cause instanceof DomainUnavailable
        ? cause
        : new DefinitionUnavailable(),
  });
}

type Scope = typeof DomainService.Type & {
  ownerId: string;
  environmentId: string;
};

function membership(scope: Scope) {
  return and(
    eq(domains.projectId, scope.projectId),
    eq(domains.serviceId, scope.serviceId),
    eq(domains.ownerId, scope.ownerId),
    eq(domains.environmentId, scope.environmentId),
  );
}

export const serviceDomains = Effect.fn("serviceDomains")(function* (
  ownerId: string,
  input: typeof DomainService.Type,
) {
  return yield* ownedDomains(ownerId, input, async (tx, scope) => {
    const expiresAt =
      sql`${names.verifiedAt} + ${settings.proofHours} * interval '1 hour'`.mapWith(
        names.verifiedAt,
      );
    const entries = await tx
      .select({
        id: domains.id,
        domain: domains.domain,
        failure: domains.failure,
        verifiedAt: names.verifiedAt,
        expiresAt,
        incomplete: sql<boolean>`${domains.attempt} is not null`,
        current: sql<boolean>`coalesce(
          ${domains.attempt} is null and ${domains.failure} is null
          and ${names.verifiedAt} <= statement_timestamp()
          and ${expiresAt} > statement_timestamp(),
          false
        )`,
      })
      .from(domains)
      .leftJoin(
        names,
        and(
          eq(names.serviceDomainId, domains.id),
          eq(names.domain, domains.domain),
        ),
      )
      .where(membership(scope))
      .orderBy(domains.domain);
    const routing =
      activation.publicWorkloads && settings.verification && settings.routing;
    return {
      environmentId: scope.environmentId,
      verification: settings.verification,
      entries: entries.map((entry) => ({
        ...entry,
        expiresAt: entry.current ? entry.expiresAt : null,
        url:
          routing &&
          entry.current &&
          allowedDomain(entry.domain) === entry.domain
            ? `https://${entry.domain}/`
            : null,
      })),
    };
  });
});

function policy() {
  return {
    ...settings,
    consoleHost: new URL(process.env.NEXT_PUBLIC_WORKOS_REDIRECT_URI!).hostname,
    hostedZone: process.env.BASE_DOMAIN ?? "",
  };
}

function allowedDomain(value: string) {
  return customDomain(value, policy());
}

export const checkDomainHTTPS = Effect.fn("checkDomainHTTPS")(function* (
  ownerId: string,
  input: typeof DomainProbe.Type,
) {
  // Only an ID crosses the management boundary. The exact destination comes
  // from the currently authorized production binding, never a submitted URL.
  const current = yield* serviceDomains(ownerId, input);
  const entry = current.entries.find((item) => item.id === input.id);
  if (!entry?.url || current.environmentId !== input.environmentId) {
    return yield* new ProjectUnavailable();
  }
  if (!settings.publicIngress.length) return "unconfigured" as const;
  const ok = yield* probePlatformURL(entry.url, entry.domain, policy());
  const refreshed = yield* serviceDomains(ownerId, input);
  if (
    !refreshed.entries.some(
      (item) => item.id === entry.id && item.url === entry.url,
    )
  ) {
    return yield* new ProjectUnavailable();
  }
  return ok ? ("ok" as const) : ("failed" as const);
});

const checkRecord = Effect.fn("checkDomainRecord")(function* (
  domain: string,
  id: string,
) {
  if (!settings.verification || allowedDomain(domain) !== domain) {
    return yield* new DomainUnavailable();
  }
  const resolver = yield* Effect.acquireRelease(
    Effect.sync(() => new Resolver({ timeout: 1500, tries: 2 })),
    (resolver) => Effect.sync(() => resolver.cancel()),
  );
  const records = yield* Effect.tryPromise({
    try: () => {
      if (settings.nameservers.length) {
        resolver.setServers(settings.nameservers);
      }
      return resolver.resolveTxt(`_nmt.${domain}.`);
    },
    catch: () => new DomainUnavailable(),
  }).pipe(
    Effect.timeout("4 seconds"),
    Effect.orElseSucceed(() => []),
  );
  return records.some((parts) => parts.join("") === `nmt-verification=${id}`);
});

export const changeDomain = Effect.fn("changeDomain")(function* (
  ownerId: string,
  input: typeof DomainChange.Type,
) {
  if (input.action === "add") {
    const domain = allowedDomain(input.domain);
    if (!domain) return yield* new DomainUnavailable();
    return yield* ownedDomains(ownerId, input, async (tx, scope) => {
      await tx
        .insert(domains)
        .values({ ...scope, domain })
        .onConflictDoNothing();
    });
  }
  const { id } = input;
  if (input.action === "remove") {
    return yield* ownedDomains(ownerId, input, async (tx, scope) => {
      const [removed] = await tx
        .delete(domains)
        .where(and(membership(scope), eq(domains.id, id)))
        .returning({ id: domains.id });
      if (!removed) throw new ProjectUnavailable();
    });
  }

  // No lifecycle lock during DNS. An unfinished recheck suspends traffic,
  // retaining the reservation until a new result or explicit removal.
  const attempt = randomUUID();
  const domain = yield* ownedDomains(ownerId, input, async (tx, scope) => {
    const [claim] = await tx
      .update(domains)
      .set({ attempt })
      .where(and(membership(scope), eq(domains.id, id)))
      .returning({ domain: domains.domain });
    if (!claim) throw new ProjectUnavailable();
    if (!settings.verification) throw new DomainUnavailable();
    return claim.domain;
  });
  const verified = yield* Effect.scoped(checkRecord(domain, id));
  yield* ownedDomains(ownerId, input, async (tx, scope) => {
    const current = and(
      membership(scope),
      eq(domains.id, id),
      eq(domains.domain, domain),
      eq(domains.attempt, attempt),
    );
    const [claim] = await tx
      .select({ id: domains.id })
      .from(domains)
      .where(current)
      .for("update");
    if (!claim || !settings.verification || allowedDomain(domain) !== domain) {
      throw new ProjectUnavailable();
    }
    let failure: "record" | "conflict" | null = null;
    if (!verified) {
      await tx.delete(names).where(eq(names.serviceDomainId, id));
      failure = "record";
    } else {
      const verifiedAt = sql`statement_timestamp()`;
      const [assigned] = await tx
        .insert(names)
        .values({ domain, serviceDomainId: id, verifiedAt })
        .onConflictDoUpdate({
          target: names.domain,
          set: { verifiedAt },
          setWhere: eq(names.serviceDomainId, id),
        })
        .returning({ domain: names.domain });
      if (!assigned) failure = "conflict";
    }
    await tx.update(domains).set({ attempt: null, failure }).where(current);
  });
});
