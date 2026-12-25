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
const readRoutes = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Array(
      Schema.Struct({
        publicKey: receiptPin,
        baseUrl: Schema.NonEmptyString,
        signingKey: Schema.NonEmptyString,
        provisionerKey: Schema.optional(Schema.NonEmptyString),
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
  return { endpoint, signingKey: route.provisionerKey };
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
    ),
  );
}

function singleConnection() {
  const { API_BASE_URL, NODE_SIGNING_KEY } = readNodeConnection();
  return { baseUrl: API_BASE_URL, signingKey: NODE_SIGNING_KEY };
}

async function signedRequest(
  baseUrl: string,
  signingKey: string,
  path: string,
  input: unknown,
  signal?: AbortSignal,
  peer?: string,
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

  const key = signingIdentity(signingKey);
  if (key.asymmetricKeyType !== "ed25519") {
    throw new Error("Invalid node signing key");
  }

  const method = input === undefined ? "GET" : "POST";
  const body = input === undefined ? undefined : JSON.stringify(input);
  // A failed handshake cannot establish a definitive queue rejection.
  const nonce = peer && randomBytes(32).toString("hex");
  const challenge = await axios
    .head(url.toString(), {
      proxy: false,
      maxRedirects: 0,
      timeout: 3000,
      signal,
      headers: { "Cache-Control": "no-store", "NMT-Nonce": nonce },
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
    const transcript = ["nmt-peer-v1", nonce, id, url.pathname].join("\n");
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
  const message = Buffer.from(
    `nmt-v1\n${id}\n${method}\n${url.pathname}\n${body ?? ""}`,
  );
  const signature = sign(null, message, key).toString("base64url");
  const headers = {
    Authorization: `NMT ${id}.${signature}`,
    "Content-Type": "application/json",
  };
  return { url: url.toString(), method, headers, body };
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

export async function contextPost(input: unknown, signal: AbortSignal) {
  const routes = workloadRoutes();
  const { RELEASE_BROKER_URL, RELEASE_BROKER_SIGNING_KEY, NODE_SIGNING_KEY } =
    readReleaseConnection();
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
  return postOptions(
    await signedRequest(
      RELEASE_BROKER_URL,
      RELEASE_BROKER_SIGNING_KEY,
      "/releases/context",
      input,
      signal,
    ),
  );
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
