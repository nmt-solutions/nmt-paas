import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer } from "node:http";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";

type Distribution = {
  createTestRegistry(settings: {
    enableDeletes: boolean;
    validateBlobReferences: boolean;
  }): object;
  handleRegistryRequest(
    request: Request,
    context: object,
  ): Promise<Response | null>;
};

export async function ociServer() {
  const source = pathToFileURL(resolve(".next/oci-server.mjs"));
  const distribution: Distribution = await import(source.href);
  const store = distribution.createTestRegistry({
    enableDeletes: true,
    validateBlobReferences: true,
  });
  const publisher = randomUUID();
  const reader = randomUUID();
  const cleanup = randomUUID();
  const versions: {
    name: string;
    repository: string;
    deleted: boolean;
    id: number;
  }[] = [];
  const faults = { hideDeleted: false, loseReply: false };

  async function distribute(request: Request) {
    return (
      (await distribution.handleRegistryRequest(request, store)) ??
      new Response(null, { status: 404 })
    );
  }

  // Only the package-version API is synthetic. A successful delete must also
  // remove the digest from the independent Distribution implementation.
  async function packages(request: Request, url: URL) {
    const match =
      /^\/orgs\/nmt-solutions\/packages\/container\/(service-[a-f0-9]{64})(?:\/versions(?:\/(\d+))?)?$/.exec(
        url.pathname,
      );
    if (!match || request.headers.get("authorization") !== "Bearer " + cleanup)
      return new Response(null, { status: 403 });
    const repository = "nmt-solutions/" + match[1];
    const records = versions.filter((entry) => entry.repository === repository);
    if (!records.length) return new Response(null, { status: 404 });
    if (url.pathname.endsWith(match[1]!))
      return Response.json({
        name: match[1],
        package_type: "container",
        visibility: "private",
        owner: { login: "nmt-solutions" },
      });
    const describe = ({ id, name }: { id: number; name: string }) => ({
      id,
      name,
      url:
        "https://api.github.com/orgs/nmt-solutions/packages/container/" +
        match[1] +
        "/versions/" +
        id,
      metadata: { package_type: "container", container: { tags: [] } },
    });
    if (!match[2]) {
      const deleted = url.searchParams.get("state") === "deleted";
      return Response.json(
        records
          .filter(
            (entry) =>
              entry.deleted === deleted && (!deleted || !faults.hideDeleted),
          )
          .map(describe),
      );
    }
    const version = records.find(
      (entry) => !entry.deleted && entry.id === Number(match[2]),
    );
    if (!version) return new Response(null, { status: 404 });
    if (request.method === "GET") return Response.json(describe(version));
    if (request.method !== "DELETE") return new Response(null, { status: 405 });
    const result = await distribute(
      new Request(origin + "/v2/" + repository + "/manifests/" + version.name, {
        method: "DELETE",
      }),
    );
    if (result.status !== 202) return result;
    version.deleted = true;
    if (faults.loseReply) throw new Error("lost");
    return new Response(null, { status: 204 });
  }

  const server = createServer(async (req, res) => {
    try {
      const url = new URL(req.url!, origin);
      if (url.origin !== origin) throw new Error();
      const parts: Buffer[] = [];
      for await (const part of req) parts.push(part);
      const request = new Request(url, {
        method: req.method,
        headers: new Headers({
          authorization: req.headers.authorization ?? "",
          accept: req.headers.accept ?? "*/*",
          "content-type": req.headers["content-type"] ?? "",
          "content-length": req.headers["content-length"] ?? "0",
        }),
        body: parts.length ? new Uint8Array(Buffer.concat(parts)) : undefined,
      });
      let result: Response;
      if (url.pathname.startsWith("/orgs/"))
        result = await packages(request, url);
      else {
        const role = req.headers.authorization;
        const readOnly = request.method === "GET" || request.method === "HEAD";
        if (
          !(
            role === "Bearer " + publisher ||
            (role === "Bearer " + reader && readOnly)
          ) ||
          request.method === "DELETE"
        ) {
          res.writeHead(403).end();
          return;
        }
        result = await distribute(request);
        const match =
          /^\/v2\/(nmt-solutions\/service-[a-f0-9]{64})\/manifests\/(sha256:[a-f0-9]{64})$/.exec(
            url.pathname,
          );
        if (
          request.method === "PUT" &&
          result.status === 201 &&
          match &&
          !versions.some(
            (v) =>
              v.repository === match[1] && v.name === match[2] && !v.deleted,
          )
        ) {
          versions.push({
            id: versions.length + 1,
            name: match[2]!,
            repository: match[1]!,
            deleted: false,
          });
        }
      }
      res.writeHead(result.status, Object.fromEntries(result.headers));
      res.end(Buffer.from(await result.arrayBuffer()));
    } catch {
      res.destroy();
    }
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error();
  const origin = "http://127.0.0.1:" + address.port;
  return {
    manager: { origin, publisher, reader },
    cleanup,
    origin,
    faults,
    async status(image: string, method = "GET", token = reader) {
      const version = versions.find((item) => item.name === image);
      if (!version) throw new Error("Manifest was never published");
      const result = await fetch(
        origin + "/v2/" + version.repository + "/manifests/" + image,
        {
          method,
          headers: {
            authorization: "Bearer " + token,
            accept: "application/vnd.oci.image.manifest.v1+json",
          },
        },
      );
      await result.body?.cancel();
      return result.status;
    },
    async [Symbol.asyncDispose]() {
      server.close();
      server.closeAllConnections();
      await once(server, "close");
    },
  };
}
