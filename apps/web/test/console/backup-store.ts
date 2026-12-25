import { createHash, createHmac, randomBytes } from "node:crypto";
import { once } from "node:events";
import { createServer, type IncomingMessage } from "node:http";

export function verifySignedRequest(
  accessKeyId: string,
  secretAccessKey: string,
) {
  const sha = (data: Buffer | string) =>
    createHash("sha256").update(data).digest("hex");
  const mac = (key: Buffer | string, value: string) =>
    createHmac("sha256", key).update(value).digest();
  function authorized(req: IncomingMessage, body: Buffer) {
    const date = String(req.headers["x-amz-date"]);
    const day = date.slice(0, 8);
    const digest = sha(body);
    const scope = day + "/auto/s3/aws4_request";
    const url = new URL(req.url!, "http://127.0.0.1");
    const query = Array.from(
      url.searchParams,
      ([key, value]) =>
        encodeURIComponent(key) + "=" + encodeURIComponent(value),
    )
      .sort()
      .join("&");
    const md5 = req.headers["content-md5"];
    if (md5 && md5 !== createHash("md5").update(body).digest("base64"))
      return false;
    const condition = req.headers["if-none-match"];
    const headers =
      (md5 ? "content-md5;" : "") +
      "host;" +
      (condition ? "if-none-match;" : "") +
      "x-amz-content-sha256;x-amz-date";
    const request = [
      req.method,
      url.pathname,
      query,
      ...(md5 ? ["content-md5:" + md5] : []),
      "host:" + req.headers.host,
      ...(condition ? ["if-none-match:" + condition] : []),
      "x-amz-content-sha256:" + digest,
      "x-amz-date:" + date,
      "",
      headers,
      digest,
    ].join("\n");
    const key = [day, "auto", "s3", "aws4_request"].reduce<Buffer>(
      (value, part) => mac(value, part),
      Buffer.from("AWS4" + secretAccessKey),
    );
    const signature = mac(
      key,
      ["AWS4-HMAC-SHA256", date, scope, sha(request)].join("\n"),
    ).toString("hex");
    return (
      req.headers["x-amz-content-sha256"] === digest &&
      req.headers.authorization ===
        `AWS4-HMAC-SHA256 Credential=${accessKeyId}/${scope}, SignedHeaders=${headers}, Signature=${signature}`
    );
  }
  return authorized;
}

// An independent verifier for the narrow SigV4 subset used by the broker.
export async function backupBucket() {
  const accessKeyId = randomBytes(16).toString("hex");
  const secretAccessKey = randomBytes(32).toString("hex");
  const objects = new Map<string, Buffer>();
  const failure = {
    put: 0,
    get: 0,
    delete: 0,
    losePutReply: false,
    loseDeleteReply: false,
  };
  const authorized = verifySignedRequest(accessKeyId, secretAccessKey);
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const path = req.url!;
    if (
      !/^\/private-backups\/pg\/[0-9a-f]{64}\/\d+$/.test(path) ||
      !authorized(req, body)
    ) {
      res.writeHead(403).end();
      return;
    }
    if (req.method === "PUT") {
      if (!failure.put) objects.set(path, body);
      if (failure.losePutReply) {
        res.destroy();
        return;
      }
      res.writeHead(failure.put || 200).end();
    } else if (req.method === "DELETE") {
      if (!failure.delete) objects.delete(path);
      if (failure.loseDeleteReply) {
        res.destroy();
        return;
      }
      res.writeHead(failure.delete || 204).end();
    } else if (req.method === "HEAD") {
      res.writeHead(failure.get || (objects.has(path) ? 200 : 404)).end();
    } else if (req.method === "GET" && !failure.get && objects.has(path)) {
      res
        .writeHead(200, { "Content-Length": objects.get(path)!.length })
        .end(objects.get(path));
    } else res.writeHead(failure.get || 404).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("Missing bucket address");
  return {
    objects,
    failure,
    settings: {
      endpoint: "http://127.0.0.1:" + address.port,
      bucket: "private-backups",
      accessKeyId,
      secretAccessKey,
    },
    async close() {
      server.closeAllConnections();
      server.close();
      await once(server, "close");
    },
  };
}
