import "server-only";
import type { Pool } from "pg";
import activation from "../config/activation.json";
import { domainPolicy } from "./service-domains";
import { productionTarget } from "./production";
import { postgresEndpoint } from "./postgres-endpoint";
import {
  listenHosted,
  listenPrivate,
  type MutualTLS,
  type Certificate,
} from "./attachment-listeners";
import type { HostedTarget } from "./hosted-ingress";
import type { PrivateTarget } from "./private-network";

// The provisioner supplies handles for individual verified attachments.
// There is deliberately no HTTP operation for registering a listener,
// choosing a destination, or changing the console's activation settings.
export function managementNetwork(pool: Pool, lifetime: AbortSignal) {
  if (!activation.publicWorkloads || lifetime.aborted)
    throw new Error("Workload network unavailable");
  const scoped = (signal: AbortSignal) => AbortSignal.any([lifetime, signal]);

  return {
    async bind(
      source: Parameters<typeof listenPrivate>[2],
      target: PrivateTarget,
      certificate: MutualTLS,
    ) {
      const { slot, port } = target;
      if (
        !Number.isInteger(slot) ||
        slot < 1 ||
        slot > 65534 ||
        source.ownerId !== target.ownerId ||
        source.projectId !== target.projectId ||
        source.environmentId !== target.environmentId ||
        source.serviceId === target.serviceId
      )
        throw new Error("Invalid binding");
      const rollback = new AbortController();
      const signal = AbortSignal.any([
        lifetime,
        source.signal,
        target.signal,
        rollback.signal,
      ]);
      const route = (address: string) =>
        listenPrivate(
          pool,
          activation,
          { ...source, signal },
          [target],
          { address, port },
          certificate,
        );
      try {
        const ipv4 = await route(`10.231.${slot >> 8}.${slot & 255}`);
        const ipv6 = await route(`fd4e:4d54:1::${slot.toString(16)}`);
        return { ipv4, ipv6, close: () => rollback.abort() };
      } catch (error) {
        rollback.abort();
        throw error;
      }
    },
    ingress(
      targets: readonly HostedTarget[],
      certificate: Certificate,
      signal: AbortSignal,
    ) {
      const policy = domainPolicy();
      if (
        !policy.routing ||
        !policy.verification ||
        !policy.hostedZone ||
        !targets.length ||
        targets.some((target) => !target.guest || target.signal.aborted)
      )
        throw new Error("Ingress unavailable");
      return listenHosted(
        pool,
        activation,
        policy,
        targets,
        productionTarget,
        certificate,
        scoped(signal),
      );
    },
    postgres(attachment: Parameters<typeof postgresEndpoint>[0]) {
      return postgresEndpoint({
        ...attachment,
        signal: scoped(attachment.signal),
      });
    },
  };
}
