import { generateKeyPairSync, randomUUID, sign } from "node:crypto";

const request = globalThis.fetch;
const { privateKey, publicKey } = generateKeyPairSync("ed25519");

export const signingKey = privateKey
  .export({ type: "pkcs8", format: "der" })
  .toString("base64");
export const verificationKey = publicKey
  .export({ type: "spki", format: "der" })
  .toString("base64");

// Do not pass a management process's credentials on to the node.
export const nodeProcessSettings = {
  PATH: process.env.PATH,
  SystemRoot: process.env.SystemRoot,
  TEMP: process.env.TEMP,
  NODE_ENV: "test",
  NODE_VERIFICATION_KEY: verificationKey,
};

export function fixtureChallenge(req, res) {
  if (req.method !== "HEAD") return false;
  res.writeHead(204, { "NMT-Challenge": randomUUID() }).end();
  return true;
}

export async function authorize(url, body = "", method = "POST") {
  const response = await request(url, { method: "HEAD", redirect: "error" });
  const id = response.headers.get("nmt-challenge");
  if (!id) throw new Error("Missing challenge");
  const message = Buffer.from(
    `nmt-v1\n${id}\n${method}\n${new URL(url).pathname}\n${body}`,
  );
  const signature = sign(null, message, privateKey).toString("base64url");
  return `NMT ${id}.${signature}`;
}
