import axios from "axios";
import { createPrivateKey, sign } from "node:crypto";
import { readNodeConnection } from "./env/vars.js";

// The other end of a private tunnel terminates on the node's loopback
// listener. Never send a grant to a public address or follow redirects.
export async function nodeRequest(
  path: string,
  input?: unknown,
  signal?: AbortSignal,
) {
  const { API_BASE_URL, NODE_SIGNING_KEY } = readNodeConnection();
  const url = new URL(API_BASE_URL + path);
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

  const key = createPrivateKey({
    key: Buffer.from(NODE_SIGNING_KEY, "base64"),
    format: "der",
    type: "pkcs8",
  });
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
  const { url, body, headers } = await nodeRequest(path, input);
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
