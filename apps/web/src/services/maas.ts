import { joinedRequest } from "@repo/api-sdk/joined-request";
import "server-only";
import { randomUUID } from "node:crypto";
import { request } from "node:https";
import { isIPv4 } from "node:net";
import { isDeepStrictEqual } from "node:util";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type {
  ExistingHosts,
  ProvisioningOperations,
} from "@repo/database/schema";
import review from "../config/maas.json";

type Host = typeof ExistingHosts.$inferSelect;
export type MaasStage = NonNullable<
  typeof ProvisioningOperations.$inferSelect.maasStage
>;

class InventoryUnavailable extends Schema.TaggedError<InventoryUnavailable>()(
  "InventoryUnavailable",
  {},
) {}

const peer = Schema.Struct({
  port: Schema.Int.check(Schema.isBetween({ minimum: 1024, maximum: 65535 })),
  certificate: Schema.NonEmptyString,
});
const uuid = Schema.String.check(Schema.isUUID());
const name = Schema.String.check(Schema.isPattern(/^[a-zA-Z0-9_-]{1,64}$/));
const privateAddress = Schema.String.check(
  Schema.isPattern(/^(10\.|172\.(1[6-9]|2\d|3[01])\.|192\.168\.)[\d.]+$/),
  Schema.makeFilter(isIPv4),
);
const Review = Schema.Struct({
  // P18 failed. This build supports only isolated loopback rehearsals.
  scope: Schema.Literal("disposable-loopback"),
  controllerId: Schema.String.check(Schema.isPattern(/^[a-z0-9]{6}$/)),
  poolId: uuid,
  account: name,
  pool: name,
  bmcAddress: privateAddress,
  networkPeer: Schema.String.check(
    Schema.makeFilter(
      (value) =>
        value.endsWith(":443") && Schema.is(privateAddress)(value.slice(0, -4)),
    ),
  ),
  api: peer,
  access: peer,
  retirement: Schema.optional(
    Schema.Struct({
      role: Schema.Literal("disposable-ephemeral-worker"),
      hostId: Schema.NonEmptyString,
      nodeId: uuid,
      systemId: name,
      hardwareUuid: uuid,
      diskSerial: uuid,
      diskBytes: Schema.Int.check(
        Schema.isBetween({ minimum: 1, maximum: 1048576 }),
      ),
      witness: peer,
    }),
  ),
});
export const MaasReview = Context.Reference<unknown>(
  "web/services/MaasReview",
  {
    defaultValue: () => review,
  },
);
const decodeReview = Schema.decodeUnknownOption(Review, {
  onExcessProperty: "error",
});

export function approvedMaasRoute(
  poolId: string,
  controllerId: string,
  evidence: unknown = review,
) {
  const decoded = decodeReview(evidence);
  if (Option.isNone(decoded)) return;
  const route = decoded.value;
  if (
    route.controllerId !== controllerId ||
    route.poolId !== poolId ||
    route.api.port === route.access.port ||
    route.api.certificate.trim() === route.access.certificate.trim() ||
    route.networkPeer === route.bmcAddress + ":443"
  )
    return;
  return route;
}

type Route = typeof Review.Type;

// Enrollment alone never permits retirement. Only a separately reviewed
// synthetic worker with an independent disk witness can enter this path.
export function retirementRoute(host: Host, review: unknown) {
  if (!host.maasControllerId) return;
  const route = approvedMaasRoute(host.poolId, host.maasControllerId, review);
  const pin = route?.retirement;
  if (
    !route ||
    !pin ||
    pin.hostId !== host.hostId ||
    pin.nodeId !== host.nodeId ||
    pin.systemId !== host.maasSystemId ||
    pin.hardwareUuid !== host.maasHardwareUuid ||
    pin.diskSerial !== host.maasDiskSerial ||
    [route.api, route.access].some(
      (peer) =>
        peer.port === pin.witness.port ||
        peer.certificate.trim() === pin.witness.certificate.trim(),
    )
  )
    return;
  return { ...route, retirement: pin };
}

// The TLS authority is per peer. Use literal loopback, no DNS, proxy,
// redirects or pooled connections. No upstream diagnostics escape this boundary.
function exchange<A>(
  endpoint: typeof peer.Type,
  servername: "access.invalid" | "maas.invalid" | "witness.invalid",
  path: string,
  headers: Record<string, string>,
  schema: Schema.Codec<A, unknown>,
  form?: URLSearchParams,
) {
  const receive = (signal: AbortSignal) =>
    new Promise<string>((resolve, reject) => {
      const message = request(
        {
          host: "127.0.0.1",
          port: endpoint.port,
          agent: false,
          servername,
          ca: endpoint.certificate,
          rejectUnauthorized: true,
          method: form ? "POST" : "GET",
          path,
          headers: {
            ...headers,
            "Cache-Control": "no-store",
            ...(form && {
              "Content-Type": "application/x-www-form-urlencoded",
            }),
          },
          signal,
        },
        (response) => {
          const chunks: Buffer[] = [];
          let size = 0;
          response.on("error", reject);
          if (response.statusCode !== 200) {
            response.destroy();
            reject(new InventoryUnavailable());
            return;
          }
          response.on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (size > 512 * 1024) {
              response.destroy(new InventoryUnavailable());
              return;
            }
            chunks.push(chunk);
          });
          response.on("end", () => resolve(Buffer.concat(chunks).toString()));
        },
      );
      message.on("error", reject);
      message.end(form?.toString());
    });
  return joinedRequest({
    try: receive,
    catch: () => new InventoryUnavailable(),
  }).pipe(
    Effect.timeout("4 seconds"),
    Effect.flatMap(
      Schema.decodeUnknownEffect(
        Schema.fromJsonString(schema),
        servername === "witness.invalid"
          ? { onExcessProperty: "error" }
          : undefined,
      ),
    ),
    Effect.mapError(() => new InventoryUnavailable()),
  );
}

const Access = Schema.Struct({
  challenge: uuid,
  poolId: uuid,
  controllerId: name,
  systemId: name,
  hardwareUuid: uuid,
  diskSerial: Schema.String,
  hostId: Schema.String,
  privateApi: Schema.Literal(true),
  privateBmc: Schema.Literal(true),
  bmcAddress: privateAddress,
  ephemeral: Schema.Literal(true),
  quarantined: Schema.Literal(false),
  allocation: Schema.NullOr(uuid),
  deployment: Schema.NullOr(uuid),
  rejectedCommand: Schema.NullOr(uuid),
});

const Scan = Schema.Struct({
  id: uuid,
  bytesRead: Schema.Int,
  nonzeroBytes: Schema.Int,
  canaryPresent: Schema.Boolean,
  sha256: Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)),
});

const observation = {
  challenge: uuid,
  retirementId: uuid,
  operationId: uuid,
  operatorId: Schema.NonEmptyString,
  poolId: uuid,
  nodeId: uuid,
  hostId: Schema.NonEmptyString,
  publicKey: Schema.NonEmptyString,
  controllerId: name,
  systemId: name,
  hardwareUuid: uuid,
  diskSerial: uuid,
  diskBytes: Schema.Int,
  diskCount: Schema.Literal(1),
  role: Schema.Literal("disposable-ephemeral-worker"),
  protectedData: Schema.Literal(false),
  guestsStopped: Schema.Boolean,
  writersDetached: Schema.Boolean,
  startsFenced: Schema.Boolean,
  fenceId: uuid,
  identityRemoved: Schema.Boolean,
  scan: Schema.NullOr(Scan),
  releaseCommand: Schema.NullOr(uuid),
  releaseOperation: Schema.NullOr(uuid),
  releasedRetirement: Schema.NullOr(uuid),
};
const Observation = Schema.Struct(observation);
export const Fence = Schema.Struct({
  ...observation,
  guestsStopped: Schema.Literal(true),
  writersDetached: Schema.Literal(true),
  startsFenced: Schema.Literal(true),
});

export const inspectRetirement = Effect.fn("inspectRetirement")(function* (
  route: NonNullable<ReturnType<typeof retirementRoute>>,
  host: Host,
  operatorId: string,
  operationId: string,
  retirementId: string,
) {
  const challenge = randomUUID();
  const proof = yield* exchange(
    route.retirement.witness,
    "witness.invalid",
    "/v1/retirement/" + retirementId,
    { "NMT-Challenge": challenge },
    Observation,
  );
  if (
    proof.challenge !== challenge ||
    proof.retirementId !== retirementId ||
    proof.operationId !== operationId ||
    proof.operatorId !== operatorId ||
    proof.poolId !== host.poolId ||
    proof.nodeId !== host.nodeId ||
    proof.hostId !== host.hostId ||
    proof.publicKey !== host.publicKey ||
    proof.controllerId !== host.maasControllerId ||
    proof.systemId !== host.maasSystemId ||
    proof.hardwareUuid !== host.maasHardwareUuid ||
    proof.diskSerial !== host.maasDiskSerial ||
    proof.diskBytes !== route.retirement.diskBytes
  )
    return yield* new InventoryUnavailable();
  return proof;
});
const Version = Schema.Struct({
  version: Schema.Literal("3.7.5"),
  capabilities: Schema.Array(Schema.String),
});
const Controller = Schema.Struct({
  system_id: name,
  node_type: Schema.Literal(4),
});
const Account = Schema.Struct({ username: name });
const Machine = Schema.Struct({
  system_id: name,
  hardware_uuid: uuid,
  node_type: Schema.Literal(0),
  locked: Schema.Literal(false),
  architecture: Schema.Literal("amd64/generic"),
  power_type: Schema.Literal("redfish"),
  boot_disk: Schema.Struct({ serial: Schema.NonEmptyString }),
  pool: Schema.Struct({ name }),
  status_name: Schema.Literals(["Ready", "Allocated", "Deploying", "Deployed"]),
  owner: Schema.NullOr(Schema.String),
  osystem: Schema.String,
  distro_series: Schema.String,
});

function authorization(now: number) {
  const [consumer, token, secret, extra] =
    process.env.MAAS_API_KEY?.split(":") ?? [];
  if (
    !consumer ||
    !token ||
    !secret ||
    extra !== undefined ||
    ![consumer, token, secret].every((part) => /^[\w-]+$/.test(part))
  )
    throw new InventoryUnavailable();
  const fields = {
    oauth_version: "1.0",
    oauth_signature_method: "PLAINTEXT",
    oauth_consumer_key: consumer,
    oauth_token: token,
    oauth_signature: "&" + secret,
    oauth_timestamp: String(Math.floor(now / 1000)),
    oauth_nonce: randomUUID().replaceAll("-", ""),
  };
  return (
    "OAuth " +
    Object.entries(fields)
      .map(([field, value]) => field + '="' + encodeURIComponent(value) + '"')
      .join(", ")
  );
}

// Only the public approval travels in cloud-init. The manager image supplies
// the runtime and obtains unique keys independently. Grants follow peer proof.
function cloudConfig(host: Host, ownerId: string, networkPeer: string) {
  const { nodeId, hostId, poolId, bundleDigest, template } = host;
  const approval = {
    nodeId,
    hostId,
    poolId,
    bundleDigest,
    template,
    ownerId,
    networkPeer,
  };
  const yaml = [
    "#cloud-config",
    "write_files:",
    "  - path: /etc/nmt/existing-host.json",
    "    permissions: '0600'",
    "    content: |",
    "      " + JSON.stringify(approval),
    "",
  ].join("\n");
  return Buffer.from(yaml).toString("base64");
}

export function maasWorker(
  route: Route,
  host: Host,
  operatorId: string,
  operationId: string,
) {
  const systemId = host.maasSystemId!;
  const machinePath = "machines/" + systemId + "/";

  const api = Effect.fnUntraced(function* <A>(
    path: string,
    schema: Schema.Codec<A, unknown>,
    form?: URLSearchParams,
  ) {
    const now = yield* Clock.currentTimeMillis;
    const header = yield* Effect.try({
      try: () => authorization(now),
      catch: () => new InventoryUnavailable(),
    });
    return yield* exchange(
      route.api,
      "maas.invalid",
      "/MAAS/api/2.0/" + path,
      { Authorization: header },
      schema,
      form,
    );
  });

  function matchesMachine(machine: typeof Machine.Type) {
    return (
      machine.system_id === systemId &&
      machine.pool.name === route.pool &&
      machine.hardware_uuid === host.maasHardwareUuid &&
      machine.boot_disk.serial === host.maasDiskSerial
    );
  }

  const inspect = Effect.fn("inspectMaasWorker")(function* () {
    const challenge = randomUUID();
    const access = yield* exchange(
      route.access,
      "access.invalid",
      "/v1/access/" + route.controllerId + "/" + systemId,
      { "NMT-Challenge": challenge },
      Access,
    );
    if (
      access.challenge !== challenge ||
      access.poolId !== host.poolId ||
      access.controllerId !== route.controllerId ||
      access.bmcAddress !== route.bmcAddress ||
      access.systemId !== systemId ||
      access.hardwareUuid !== host.maasHardwareUuid ||
      access.diskSerial !== host.maasDiskSerial ||
      access.hostId !== host.hostId
    )
      return yield* new InventoryUnavailable();

    const version = yield* api("version/", Version);
    if (!version.capabilities.includes("authenticate-api"))
      return yield* new InventoryUnavailable();
    const racks = yield* api("rackcontrollers/", Schema.Array(Controller));
    if (racks.length !== 1 || racks[0]?.system_id !== route.controllerId)
      return yield* new InventoryUnavailable();
    const account = yield* api("users/?op=whoami", Account);
    if (account.username !== route.account)
      return yield* new InventoryUnavailable();

    // Require a dedicated inventory. The controller does not reliably return
    // agent_name. Match both inventory views and independent operation evidence.
    const inventory = yield* api("machines/", Schema.Array(Machine));
    const machine = yield* api(machinePath, Machine);
    if (
      inventory.length !== 1 ||
      !isDeepStrictEqual(inventory[0], machine) ||
      !matchesMachine(machine)
    )
      return yield* new InventoryUnavailable();
    const status = machine.status_name;
    const allocated = status !== "Ready";
    const deployed = status === "Deploying" || status === "Deployed";
    if (
      machine.owner !== (allocated ? route.account : null) ||
      access.allocation !== (allocated ? operationId : null) ||
      access.deployment !== (deployed ? operationId : null) ||
      (deployed &&
        (machine.osystem !== "custom" ||
          machine.distro_series !== "nmt-ubuntu-2604"))
    )
      return yield* new InventoryUnavailable();
    return { status, rejectedCommand: access.rejectedCommand };
  });

  function send(path: string, command: string, values: Record<string, string>) {
    const form = new URLSearchParams({
      ...values,
      agent_name: operationId,
      comment: operationId + " " + command,
    });
    return api(path, Machine, form).pipe(
      Effect.map(
        (machine) => matchesMachine(machine) && machine.owner === route.account,
      ),
      Effect.catch(() => Effect.succeed(false)),
    );
  }
  return {
    inspect,
    // Only the separately approved disposable identity has a release
    // contract. A controller response alone never settles the commitment.
    release: (retirementId: string, command: string) => {
      if (!retirementRoute(host, route)) return Effect.succeed(false);
      const form = new URLSearchParams({
        comment: [operationId, command, retirementId].join(" "),
      });
      return api(machinePath + "?op=release", Machine, form).pipe(
        Effect.map(
          (machine) =>
            matchesMachine(machine) &&
            machine.owner === null &&
            machine.status_name === "Ready",
        ),
        Effect.catch(() => Effect.succeed(false)),
      );
    },
    allocate: (command: string) =>
      send("machines/?op=allocate", command, {
        system_id: systemId,
        pool: route.pool,
      }),
    deploy: (command: string) =>
      send(machinePath + "?op=deploy", command, {
        distro_series: "custom/nmt-ubuntu-2604",
        user_data: cloudConfig(host, operatorId, route.networkPeer),
      }),
  };
}

// Each intent is committed under the demand and pool locks before its POST.
// A timeout is never proof that a command did not reach the controller.
export const provisionMaas = Effect.fn("provisionMaas")(function* <E>(
  worker: ReturnType<typeof maasWorker>,
  stage: MaasStage | null,
  previousCommand: string | null,
  advance: (next: MaasStage, command?: string) => Effect.Effect<void, E>,
) {
  let observation = yield* worker.inspect();
  const rejected =
    previousCommand !== null && observation.rejectedCommand === previousCommand;
  if (!stage || (stage === "allocating" && rejected)) {
    if (observation.status !== "Ready")
      return yield* new InventoryUnavailable();
    const command = randomUUID();
    yield* advance("allocating", command);
    if (!(yield* worker.allocate(command))) return false;
    stage = "allocating";
    observation = yield* worker.inspect();
  }
  if (stage === "allocating" || (stage === "deploying" && rejected)) {
    if (observation.status !== "Allocated")
      return yield* new InventoryUnavailable();
    const command = randomUUID();
    yield* advance("deploying", command);
    if (!(yield* worker.deploy(command))) return false;
    stage = "deploying";
    observation = yield* worker.inspect();
  }
  if (observation.status === "Deploying" && stage !== "deployed") {
    yield* advance("installing");
    return false;
  }
  if (observation.status !== "Deployed")
    return yield* new InventoryUnavailable();
  yield* advance("deployed");
  return true;
});
