import assert from "node:assert/strict";
import { createServer } from "node:http";
import Docker from "dockerode";

// External Docker HTTP fixture. No real-daemon compatibility is claimed.
export async function retirementDockerFixture() {
  type Container = {
    Id: string;
    Names: string[];
    State: string;
    Labels: Record<string, string>;
  };
  const containers = new Map<string, Container>();
  const info = { ID: "test-host", Labels: [] as string[] };
  const images = new Map<
    string,
    { Id: string; Labels: Record<string, string>; RepoTags: string[] }
  >();
  const volumes = [{ Name: "finance-db" }];
  const lostChanges = new Set<string>();
  const failures = new Set<string>();
  const changedOwnership = new Set<string>();
  const disappear = new Set<string>();
  const heldInspections = new Map<string, () => void>();
  const server = createServer((request, response) => {
    const url = new URL(request.url!, "http://docker");
    const send = (code: number, body?: unknown) => {
      response.writeHead(code, { "content-type": "application/json" });
      response.end(body === undefined ? undefined : JSON.stringify(body));
    };
    if (request.method === "GET" && url.pathname === "/info") {
      return send(200, info);
    }
    if (request.method === "GET" && url.pathname === "/volumes") {
      return send(200, { Volumes: volumes });
    }
    if (request.method === "GET" && url.pathname === "/images/json") {
      return send(200, [...images.values()]);
    }
    const image = /^\/images\/([^/]+)(\/json)?$/.exec(url.pathname);
    if (image) {
      const id = decodeURIComponent(image[1]!);
      const item = images.get(id);
      if (!item) return send(404, { message: "No such image" });
      if (request.method === "GET" && image[2]) {
        return send(200, { ...item, Config: { Labels: item.Labels } });
      }
      if (request.method === "DELETE") {
        assert.equal(url.searchParams.get("noprune"), "true");
        assert.equal(url.searchParams.get("force"), "false");
        images.delete(id);
        return send(200, [{ Deleted: id }]);
      }
    }
    if (request.method === "GET" && url.pathname === "/containers/json")
      return send(200, [...containers.values()]);
    const action = /^\/containers\/([^/]+)\/(start|stop)$/.exec(url.pathname);
    if (request.method === "POST" && action) {
      const item = containers.get(action[1]!);
      if (!item) return send(404);
      item.State = action[2] === "start" ? "running" : "exited";
      if (lostChanges.delete(item.Id)) {
        response.destroy();
        return;
      }
      return send(204);
    }
    const match = /^\/containers\/([^/]+)(\/json)?$/.exec(url.pathname);
    if (!match) return send(500, { message: "Unexpected Docker operation" });
    const id = match[1]!;
    const container = containers.get(id);
    if (!container) return send(404, { message: "No such container" });
    const held = heldInspections.get(id);
    if (request.method === "GET" && match[2] && held) {
      held();
      response.once("close", () => heldInspections.delete(id));
      return;
    }
    if (request.method === "GET" && match[2])
      return send(200, {
        Id: id,
        Name: container.Names[0],
        State: {
          Running: container.State === "running",
          Status: container.State,
        },
        Mounts: [],
        HostConfig: {
          Privileged: false,
          Runtime: "io.containerd.kata.v2",
          NetworkMode: "none",
          Devices: [],
          DeviceRequests: [],
        },
        Config: {
          Labels: changedOwnership.has(id)
            ? { ...container.Labels, "nmt.app-id": "99999" }
            : container.Labels,
        },
      });
    if (request.method === "DELETE") {
      assert.equal(url.searchParams.get("force"), "true");
      assert.ok(
        !["true", "1"].includes(url.searchParams.get("v") ?? ""),
        "Retirement never removes volumes",
      );
      if (failures.has(id))
        return send(500, {
          message: "fixture-host-secret must never reach owner",
        });
      containers.delete(id);
      return send(disappear.has(id) ? 404 : 204);
    }
    return send(500, { message: "Unexpected Docker operation" });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const host = `http://127.0.0.1:${address.port}`;
  const docker = new Docker({
    host: "127.0.0.1",
    port: address.port,
    protocol: "http",
  });
  return {
    info,
    images,
    volumes,
    docker,
    host,
    lostChanges,
    failures,
    changedOwnership,
    disappear,
    heldInspections,
    seed(
      appId: number,
      deploymentId: number,
      id = `runtime-${deploymentId}`,
      overrides: Partial<Container> = {},
    ) {
      containers.set(id, {
        Id: id,
        Names: [`/deployment-${deploymentId}`],
        State: "running",
        Labels: {
          "nmt.app-id": String(appId),
          "nmt.deployment-id": String(deploymentId),
          "nmt.artifact": "runtime",
          "nmt.owner-id": "user_owner",
        },
        ...overrides,
      });
      return id;
    },
    async close() {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}
