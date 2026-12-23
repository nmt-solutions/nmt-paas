import "server-only";
import { Resolver } from "node:dns/promises";
import { request } from "node:http";
import { BlockList, isIP } from "node:net";
import { connect, type TLSSocket } from "node:tls";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { customDomain, type DomainPolicy } from "./domain-policy";

type ProbePolicy = DomainPolicy & { publicIngress: readonly string[] };
type Network = {
  lookup: (name: string, signal: AbortSignal) => Promise<string[]>;
  connect: (address: string, servername: string) => TLSSocket;
};
class ProbeFailed extends Schema.TaggedError<ProbeFailed>()(
  "ProbeFailed",
  {},
) {}

const excluded = new BlockList();
for (const [address, prefix] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.88.99.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
] as const) {
  excluded.addSubnet(address, prefix);
}
excluded.addSubnet("2001::", 23, "ipv6");
excluded.addSubnet("2001:db8::", 32, "ipv6");
excluded.addSubnet("2002::", 16, "ipv6");
excluded.addSubnet("3fff::", 20, "ipv6");
const globalV6 = new BlockList();
globalV6.addSubnet("2000::", 3, "ipv6");

function publicAddress(value: string) {
  if (value.includes("%")) return false;
  if (isIP(value) === 4) return !excluded.check(value);
  return (
    isIP(value) === 6 &&
    globalV6.check(value, "ipv6") &&
    !excluded.check(value, "ipv6")
  );
}

const network: Network = {
  async lookup(name, signal) {
    const resolver = new Resolver({ timeout: 1500, tries: 2 });
    const cancel = () => resolver.cancel();
    signal.addEventListener("abort", cancel, { once: true });
    const noData = (error: NodeJS.ErrnoException) => {
      if (error.code === "ENODATA") return [];
      throw error;
    };
    try {
      const answers = await Promise.all([
        resolver.resolve4(name + ".").catch(noData),
        resolver.resolve6(name + ".").catch(noData),
      ]);
      return answers.flat();
    } finally {
      signal.removeEventListener("abort", cancel);
      cancel();
    }
  },
  connect: (address, servername) =>
    connect({ host: address, port: 443, servername, rejectUnauthorized: true }),
};

// This is a liveness check, never a general URL fetcher. The service supplies
// the independently verified name. Compare raw input before URL normalization.
// Do not return headers, bodies, addresses or TLS errors to the console.
export const probePlatformURL = Effect.fn("probePlatformURL")(function* (
  url: string,
  verifiedDomain: string,
  policy: ProbePolicy,
  transport: Network = network,
) {
  if (
    !policy.publicIngress.length ||
    customDomain(verifiedDomain, policy) !== verifiedDomain ||
    url !== `https://${verifiedDomain}/`
  ) {
    return false;
  }

  return yield* Effect.tryPromise({
    try: async (signal) => {
      const answers = await transport.lookup(verifiedDomain, signal);
      const address = answers[0];
      if (
        !address ||
        !answers.every(
          (ip) => publicAddress(ip) && policy.publicIngress.includes(ip),
        )
      ) {
        return false;
      }
      signal.throwIfAborted();
      // Use the literal checked address for this socket, with the original
      // name for SNI and certificate verification. No DNS retry, agent pool,
      // environment proxy, automatic redirect or forwarded credentials.
      return new Promise<boolean>((resolve, reject) => {
        const probe = request(
          {
            method: "HEAD",
            path: "/",
            headers: { Host: verifiedDomain },
            signal,
            createConnection: () => transport.connect(address, verifiedDomain),
          },
          (reply) => {
            const status = reply.statusCode ?? 0;
            reply.destroy();
            resolve(status >= 200 && status < 300);
          },
        );
        probe.once("error", reject);
        probe.end();
      });
    },
    catch: () => new ProbeFailed(),
  }).pipe(
    Effect.timeout("5 seconds"),
    Effect.orElseSucceed(() => false),
  );
});
