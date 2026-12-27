import { randomBytes, randomUUID, createHash } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { verifySignedRequest } from "./backup-store";

export async function artifactBucket() {
  const accessKeyId = randomBytes(16).toString("hex");
  const secretAccessKey = randomBytes(32).toString("hex");
  const authorized = verifySignedRequest(accessKeyId, secretAccessKey);
  const objects = new Map<string, Buffer>();
  const uploads = new Map<
    string,
    { key: string; parts: Buffer[]; tags: string[] }
  >();
  const failure = {
    part: false,
    completion: false,
    embedded: false,
    abort: false,
    loseReply: false,
    absentAbort: false,
    read: false,
    put: false,
    remove: false,
  };
  const server = createServer(async (req, res) => {
    const chunks: Buffer[] = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = Buffer.concat(chunks);
    const url = new URL(req.url!, "http://127.0.0.1");
    const key = url.pathname;
    const q = url.searchParams;
    if (
      !authorized(req, body) ||
      [...q.keys()].some(
        (name) =>
          ![
            "list-type",
            "prefix",
            "uploads",
            "partNumber",
            "uploadId",
          ].includes(name),
      )
    ) {
      res.writeHead(403).end();
      return;
    }
    if (key === "/private-artifacts/" && req.method === "GET") {
      const prefix = "/private-artifacts/" + q.get("prefix");
      if (q.has("uploads")) {
        const items = [...uploads.entries()]
          .filter(([, u]) => u.key === prefix)
          .map(
            ([id]) =>
              "<Upload><Key>" +
              q.get("prefix") +
              "</Key><UploadId>" +
              id +
              "</UploadId></Upload>",
          );
        res.end(
          "<ListMultipartUploadsResult><IsTruncated>false</IsTruncated>" +
            items.join("") +
            "</ListMultipartUploadsResult>",
        );
      } else {
        res.end(
          "<ListBucketResult><KeyCount>" +
            Number(objects.has(prefix)) +
            "</KeyCount><IsTruncated>false</IsTruncated></ListBucketResult>",
        );
      }
      return;
    }
    if (!/^\/private-artifacts\/objects\/[a-f0-9-]{36}$/.test(key)) {
      res.writeHead(403).end();
      return;
    }
    const data = objects.get(key);
    if (
      data &&
      req.headers["if-none-match"] === "*" &&
      (req.method === "PUT" || (req.method === "POST" && q.has("uploadId")))
    ) {
      res.writeHead(412).end();
      return;
    }
    if (req.method === "POST" && q.has("uploads")) {
      const id = randomUUID() + "+/=";
      uploads.set(id, { key, parts: [], tags: [] });
      res.end(
        "<InitiateMultipartUploadResult><UploadId>" +
          id +
          "</UploadId></InitiateMultipartUploadResult>",
      );
      return;
    }
    if (q.has("uploadId")) {
      const id = q.get("uploadId")!;
      const upload = uploads.get(id);
      if (!upload || upload.key !== key) {
        res
          .writeHead(req.method === "DELETE" && failure.absentAbort ? 204 : 404)
          .end();
        return;
      }
      if (req.method === "DELETE") {
        if (!failure.abort) uploads.delete(id);
        res.writeHead(failure.abort ? 503 : 204).end();
      } else if (
        req.method === "PUT" &&
        req.headers["content-md5"] &&
        Number(q.get("partNumber")) === upload.parts.length + 1
      ) {
        if (failure.part && upload.parts.length) {
          res.writeHead(503).end();
          return;
        }
        const tag = createHash("md5").update(body).digest("hex");
        upload.parts.push(body);
        upload.tags.push(tag);
        res.writeHead(200, { ETag: '"' + tag + '"' }).end();
      } else {
        const xml = body.toString().replaceAll("&quot;", '"');
        const valid =
          upload.parts.length > 1 &&
          upload.tags.every(
            (tag, i) =>
              (i === upload.tags.length - 1 ||
                upload.parts[i]!.length === 5242880) &&
              xml.includes(
                "<PartNumber>" +
                  (i + 1) +
                  '</PartNumber><ETag>"' +
                  tag +
                  '"</ETag>',
              ),
          );
        if (!valid || failure.completion || failure.embedded) {
          res
            .writeHead(failure.embedded ? 200 : 400)
            .end("<Error><Code>InvalidPart</Code></Error>");
          return;
        }
        objects.set(key, Buffer.concat(upload.parts));
        uploads.delete(id);
        if (failure.loseReply) res.destroy();
        else res.end("<CompleteMultipartUploadResult/>");
      }
      return;
    }
    if (req.method === "PUT" && req.headers["content-md5"]) {
      if (failure.put) {
        res.writeHead(403).end("private provider diagnostics");
        return;
      }
      objects.set(key, body);
      res.writeHead(200).end();
    } else if (req.method === "DELETE") {
      if (failure.remove) {
        res.writeHead(503).end();
        return;
      }
      objects.delete(key);
      res.writeHead(204).end();
    } else if (failure.read) {
      res.writeHead(503).end("private provider diagnostics");
    } else if (!data) {
      res.writeHead(404).end();
    } else if (req.method === "HEAD") {
      res.writeHead(200, { "Content-Length": data.length }).end();
    } else if (
      req.method === "GET" &&
      req.headers.range === "bytes=0-" + (data.length - 1)
    ) {
      res
        .writeHead(206, {
          "Content-Length": data.length,
          "Content-Range": "bytes 0-" + (data.length - 1) + "/" + data.length,
        })
        .end(data);
    } else res.writeHead(400).end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("No loopback address");
  return {
    objects,
    uploads,
    failure,
    settings: {
      accessKeyId,
      secretAccessKey,
      bucket: "private-artifacts",
      endpoint: "http://127.0.0.1:" + address.port,
    },
    async [Symbol.asyncDispose]() {
      server.closeAllConnections();
      server.close();
      await once(server, "close");
    },
  };
}
