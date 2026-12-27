import axios from "axios";
import * as Data from "effect/Data";
import { joinedRequest } from "./joined-request.js";
import * as Schema from "effect/Schema";
import * as Option from "effect/Option";
import {
  createPrivateKey,
  createPublicKey,
  randomBytes,
  sign,
  verify,
} from "node:crypto";
import {
  readNodeConnection,
  readReleaseConnection,
  readWorkloadConnections,
} from "./env/vars.js";

class NodeUnavailable extends Data.TaggedError("NodeUnavailable") {}

export function nodeCommand<A>(request: (signal: AbortSignal) => Promise<A>) {
  return joinedRequest({ try: request, catch: () => new NodeUnavailable() });
}

// The other end of a private tunnel terminates on the node's loopback
// listener. Never send a grant to a public address or follow redirects.
export async function nodeRequest(
  path: string,
  input?: unknown,
  signal?: AbortSignal,
) {
  const { API_BASE_URL, NODE_SIGNING_KEY } = readNodeConnection();
  return signedRequest(API_BASE_URL, NODE_SIGNING_KEY, path, input, signal);
}

const receiptPin = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/));
const managerEndpoint = "http://127.0.0.1:18082/api/v1";
const accessValue = Schema.String.check(Schema.isPattern(/^[!-~]{1,256}$/));
const workloadTunnel = Schema.Struct({
  origin: Schema.Literal("https://workloads.nmtsolutions.in"),
  clientId: accessValue,
  clientSecret: accessValue,
});

const brokerEndpoint = "http://127.0.0.1:18083";
const brokerOrigin = "https://source-build.nmtsolutions.in";
const brokerTunnel = Schema.Struct({
  origin: Schema.Literal(brokerOrigin),
  clientId: accessValue,
  clientSecret: accessValue,
  publicKey: receiptPin,
});
type Tunnel = typeof workloadTunnel.Type | typeof brokerTunnel.Type;
const readBroker = Schema.decodeUnknownOption(
  Schema.fromJsonString(brokerTunnel),
  {
    onExcessProperty: "error",
  },
);

function accessHeaders(credentials: Tunnel) {
  return {
    "CF-Access-Client-Id": credentials.clientId,
    "CF-Access-Client-Secret": credentials.clientSecret,
  };
}

const readRoutes = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Array(
      Schema.Struct({
        publicKey: receiptPin,
        baseUrl: Schema.NonEmptyString,
        signingKey: Schema.NonEmptyString,
        provisionerKey: Schema.optional(Schema.NonEmptyString),
        cloudflare: Schema.optional(workloadTunnel),
      }),
    ),
  ),
  { onExcessProperty: "error" },
);

function publicIdentity(encoded: string) {
  const key = signingIdentity(encoded);
  if (key.asymmetricKeyType !== "ed25519")
    throw new Error("Invalid node signing key");
  return createPublicKey(key)
    .export({ format: "der", type: "spki" })
    .subarray(-32)
    .toString("hex");
}

// The enrolled receipt key is unique and immutable. A directory replaces
// the single connection entirely. Never try a second route on failure.
function workloadRoutes() {
  const { WORKLOAD_NODE_CONNECTIONS: raw, RELEASE_BROKER_SIGNING_KEY: broker } =
    readWorkloadConnections();
  if (raw === undefined) return;
  const routes = Option.getOrUndefined(readRoutes(raw));
  const invalid = new Error("Invalid private node connections");
  if (!routes?.length) throw invalid;
  const keys = new Set<string>();
  const addresses = new Set<string>();
  for (const route of routes) {
    if (route.cloudflare && route.baseUrl !== managerEndpoint) throw invalid;
    if (
      !/^https?:\/\/(?:127\.0\.0\.1|\[::1\])(?::[1-9]\d{0,4})?(?:\/api\/v1)?$/.test(
        route.baseUrl,
      )
    ) {
      throw invalid;
    }
    const url = new URL(route.baseUrl);
    const management = publicIdentity(route.signingKey);
    if (
      keys.has(management) ||
      keys.has(route.publicKey) ||
      management === route.publicKey ||
      addresses.has(url.host)
    )
      throw invalid;
    keys.add(management);
    keys.add(route.publicKey);
    if (route.provisionerKey) {
      const provisioner = publicIdentity(route.provisionerKey);
      if (keys.has(provisioner)) throw invalid;
      keys.add(provisioner);
    }
    addresses.add(url.host);
  }
  if (broker && keys.has(publicIdentity(broker))) throw invalid;
  return routes;
}

// Bootstrap always requires an explicit directory entry. Never fall back
// to the general management connection, even on a single-node installation.
export function bootstrapConnection(publicKey: string, endpoint: string) {
  const route = workloadRoutes()?.find((item) => item.publicKey === publicKey);
  if (
    !route?.provisionerKey ||
    route.baseUrl !== endpoint ||
    !endpoint.endsWith("/api/v1")
  )
    throw new Error("Private bootstrap connection unavailable");
  return {
    endpoint,
    signingKey: route.provisionerKey,
    cloudflare: route.cloudflare,
  };
}

export async function bootstrapPost(
  input: unknown,
  publicKey: string,
  endpoint: string,
  signal: AbortSignal,
) {
  const route = bootstrapConnection(publicKey, endpoint);
  return postOptions(
    await signedRequest(
      endpoint,
      route.signingKey,
      "/node/bootstrap",
      input,
      signal,
      publicKey,
      route.cloudflare,
    ),
  );
}

export async function workloadPost(
  path: "/node/preflight" | "/node/executions" | "/node/tasks",
  input: unknown,
  publicKey: string,
  signal: AbortSignal,
  approvedEndpoint?: string,
) {
  if (!Schema.is(receiptPin)(publicKey))
    throw new Error("Invalid node identity");
  const routes = workloadRoutes();
  const connection = routes
    ? routes.find((item) => item.publicKey === publicKey)
    : singleConnection();
  if (
    !connection ||
    (approvedEndpoint !== undefined &&
      (!routes || connection.baseUrl !== approvedEndpoint))
  )
    throw new Error("Private node connection unavailable");
  return postOptions(
    await signedRequest(
      connection.baseUrl,
      connection.signingKey,
      path,
      input,
      signal,
      publicKey,
      connection.cloudflare,
    ),
  );
}

function singleConnection() {
  const { API_BASE_URL, NODE_SIGNING_KEY } = readNodeConnection();
  return {
    baseUrl: API_BASE_URL,
    signingKey: NODE_SIGNING_KEY,
    cloudflare: undefined,
  };
}

async function signedRequest(
  baseUrl: string,
  signingKey: string,
  path: string,
  input: unknown,
  signal?: AbortSignal,
  peer?: string,
  cloudflare?: Tunnel,
) {
  const url = new URL(baseUrl + path);
  if (
    !["127.0.0.1", "[::1]"].includes(url.hostname) ||
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new Error("A private loopback connection is required");
  }

  // Never forward Access credentials across applications, even when two
  // private listeners happen to use the same path.
  if (cloudflare) {
    const permitted =
      cloudflare.origin === brokerOrigin
        ? baseUrl === brokerEndpoint && path === "/releases/context"
        : baseUrl === managerEndpoint &&
          [
            "/node/preflight",
            "/node/bootstrap",
            "/node/executions",
            "/node/tasks",
          ].includes(path);
    if (!peer || !permitted) {
      throw new Error("Invalid private tunnel route");
    }
  }
  const destination = cloudflare ? cloudflare.origin + url.pathname : url.href;
  const key = signingIdentity(signingKey);
  if (key.asymmetricKeyType !== "ed25519") {
    throw new Error("Invalid node signing key");
  }

  const method = input === undefined ? "GET" : "POST";
  const body = input === undefined ? undefined : JSON.stringify(input);
  const { id, state } = await challengePeer(
    destination,
    signal,
    peer,
    cloudflare,
  );
  if (state === "waiting") throw new Error("Source broker not ready");
  const message = Buffer.from(
    `nmt-v1\n${id}\n${method}\n${url.pathname}\n${body ?? ""}`,
  );
  const signature = sign(null, message, key).toString("base64url");
  const headers = {
    ...(cloudflare && accessHeaders(cloudflare)),
    Authorization: `NMT ${id}.${signature}`,
    "Content-Type": "application/json",
  };
  return { url: destination, method, headers, body };
}

async function challengePeer(
  destination: string,
  signal?: AbortSignal,
  peer?: string,
  cloudflare?: Tunnel,
) {
  // A failed handshake cannot establish a definitive queue rejection.
  const nonce = peer && randomBytes(32).toString("hex");
  const challenge = await axios
    .head(destination, {
      proxy: false,
      maxRedirects: 0,
      timeout: 3000,
      signal,
      headers: {
        ...(cloudflare && accessHeaders(cloudflare)),
        "Cache-Control": "no-store",
        "NMT-Nonce": nonce,
      },
    })
    .catch(() => {
      throw new Error("Node challenge unavailable");
    });
  const id = challenge.headers["nmt-challenge"];
  if (
    challenge.status !== 204 ||
    typeof id !== "string" ||
    !/^[0-9a-f-]{36}$/.test(id)
  )
    throw new Error("Node challenge unavailable");
  // Authenticate the far end before sending any scope, guest credential
  // or task input. The private tunnel supplies confidentiality and affinity.
  const broker = cloudflare?.origin === brokerOrigin;
  const state: unknown = broker
    ? challenge.headers["nmt-source-state"]
    : undefined;
  if (broker && state !== "ready" && state !== "waiting") {
    throw new Error("Source broker state unavailable");
  }
  if (peer) {
    const proof = challenge.headers["nmt-peer"];
    const pin = createPublicKey({
      format: "jwk",
      key: {
        kty: "OKP",
        crv: "Ed25519",
        x: Buffer.from(peer, "hex").toString("base64url"),
      },
    });
    const path = new URL(destination).pathname;
    const transcript = broker
      ? ["nmt-source-v1", nonce, id, path, state].join("\n")
      : ["nmt-peer-v1", nonce, id, path].join("\n");
    if (
      typeof proof !== "string" ||
      !/^[A-Za-z0-9_-]{86}$/.test(proof) ||
      !verify(
        null,
        Buffer.from(transcript),
        pin,
        Buffer.from(proof, "base64url"),
      )
    )
      throw new Error("Private node identity unavailable");
  }
  return { id, state };
}

// Probe from the deployed console after the manager is active. A HEAD challenge
// proves the pinned peer is reachable without authorizing any workload action.
export async function checkWorkloadTunnel(signal: AbortSignal) {
  const route = workloadRoutes()?.find((entry) => entry.cloudflare);
  if (!route?.cloudflare) throw new Error("Workload tunnel unavailable");
  const destination = route.cloudflare.origin + "/api/v1/node/preflight";
  await requireAccess(destination, signal);
  await challengePeer(destination, signal, route.publicKey, route.cloudflare);
}

async function requireAccess(destination: string, signal: AbortSignal) {
  const denied = await axios.head(destination, {
    maxRedirects: 0,
    proxy: false,
    timeout: 3000,
    signal,
    validateStatus: () => true,
  });
  if (denied.status !== 403)
    throw new Error("Private access policy unavailable");
}

export async function nodePost(
  path: string,
  input: unknown,
  signal?: AbortSignal,
) {
  return {
    ...postOptions(await nodeRequest(path, input, signal)),
    signal,
    maxContentLength: 16_384,
  };
}

function signingIdentity(encoded: string) {
  return createPrivateKey({
    key: Buffer.from(encoded, "base64"),
    format: "der",
    type: "pkcs8",
  });
}

function sourceConnection() {
  const routes = workloadRoutes();
  const {
    RELEASE_BROKER_URL,
    RELEASE_BROKER_CONNECTION,
    RELEASE_BROKER_SIGNING_KEY,
    NODE_SIGNING_KEY,
  } = readReleaseConnection();
  const legacyKey = routes
    ? NODE_SIGNING_KEY
    : readNodeConnection().NODE_SIGNING_KEY;
  if (
    legacyKey &&
    signingIdentity(RELEASE_BROKER_SIGNING_KEY).equals(
      signingIdentity(legacyKey),
    )
  ) {
    throw new Error("An independent source broker connection is required");
  }
  const signingKey = RELEASE_BROKER_SIGNING_KEY;
  if (RELEASE_BROKER_URL) {
    return { baseUrl: RELEASE_BROKER_URL, signingKey, cloudflare: undefined };
  }
  const tunnel = Option.getOrUndefined(readBroker(RELEASE_BROKER_CONNECTION));
  if (
    !tunnel ||
    publicIdentity(signingKey) === tunnel.publicKey ||
    routes?.some(
      (route) =>
        route.publicKey === tunnel.publicKey ||
        publicIdentity(route.signingKey) === tunnel.publicKey ||
        (route.provisionerKey &&
          publicIdentity(route.provisionerKey) === tunnel.publicKey) ||
        route.cloudflare?.clientId === tunnel.clientId ||
        route.cloudflare?.clientSecret === tunnel.clientSecret,
    )
  )
    throw new Error("Invalid source broker connection");
  return { baseUrl: brokerEndpoint, signingKey, cloudflare: tunnel };
}

export async function checkSourceBroker(signal: AbortSignal) {
  const { cloudflare } = sourceConnection();
  if (!cloudflare) throw new Error("Private source tunnel unavailable");
  const destination = cloudflare.origin + "/releases/context";
  await requireAccess(destination, signal);
  const proof = await challengePeer(
    destination,
    signal,
    cloudflare.publicKey,
    cloudflare,
  );
  return proof.state === "ready";
}

export async function contextPost(input: unknown, signal: AbortSignal) {
  const { baseUrl, signingKey, cloudflare } = sourceConnection();
  const request = postOptions(
    await signedRequest(
      baseUrl,
      signingKey,
      "/releases/context",
      input,
      signal,
      cloudflare?.publicKey,
      cloudflare,
    ),
  );
  // Only staging waits for the dependency scan and verified downloads.
  // Allow the broker's 75 second deadline to expire before the client.
  return { ...request, timeout: 80_000 };
}

function postOptions({
  url,
  body,
  headers,
}: Awaited<ReturnType<typeof signedRequest>>) {
  return {
    url,
    data: body,
    method: "POST",
    headers,
    proxy: false as const,
    maxRedirects: 0,
    timeout: 12_000,
  };
}
