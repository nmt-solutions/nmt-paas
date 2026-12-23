import axios from "axios";
import { createPrivateKey, sign } from "node:crypto";
import { readNodeConnection, readReleaseConnection } from "./env/vars.js";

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

async function signedRequest(
  baseUrl: string,
  signingKey: string,
  path: string,
  input: unknown,
  signal?: AbortSignal,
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
  const challenge = await axios
    .head(url.toString(), {
      proxy: false,
      maxRedirects: 0,
      timeout: 3000,
      signal,
      headers: { "Cache-Control": "no-store" },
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

export async function nodePost(path: string, input: unknown) {
  return postOptions(await nodeRequest(path, input));
}

function signingIdentity(encoded: string) {
  return createPrivateKey({
    key: Buffer.from(encoded, "base64"),
    format: "der",
    type: "pkcs8",
  });
}

export async function contextPost(input: unknown, signal: AbortSignal) {
  const { RELEASE_BROKER_URL, RELEASE_BROKER_SIGNING_KEY, NODE_SIGNING_KEY } =
    readReleaseConnection();
  if (
    signingIdentity(RELEASE_BROKER_SIGNING_KEY).equals(
      signingIdentity(NODE_SIGNING_KEY),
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
