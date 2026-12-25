import { randomBytes, randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, type ServerOptions } from "node:https";
import type { RequestListener } from "node:http";
import { text } from "node:stream/consumers";
import { isDeepStrictEqual } from "node:util";
import type { existingHostFixture } from "../../../../tests/existing-host-fixture";
import { domainTLS } from "./domain-tls";

type Candidate = Awaited<ReturnType<typeof existingHostFixture>>;

async function peer(name: string, handle: RequestListener) {
  const { key, cert } = domainTLS([name]);
  const options: ServerOptions = { key, cert };
  const server = createServer(options, handle);
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string")
    throw new Error("No fixture port");
  return {
    route: { port: address.port, certificate: cert.toString() },
    close() {
      server.closeAllConnections();
      server.close();
    },
  };
}

export function disposableMachine() {
  return {
    controllerId: "rack01",
    systemId: randomBytes(3).toString("hex"),
    hardwareUuid: randomUUID(),
    diskSerial: randomUUID(),
  };
}

export async function maasFixture(
  candidate: Candidate,
  machine = disposableMachine(),
) {
  const { systemId, controllerId, hardwareUuid, diskSerial } = machine;
  const { approval } = candidate;
  const networkPeer = "10.45.0.8:443";
  const bmcAddress = "10.46.0.9";
  const account = "pool-operator";
  const pool = "ephemeral";
  const keys = Array.from({ length: 3 }, () => randomBytes(24).toString("hex"));
  const used = new Set<string>();
  const state = {
    status: "Ready",
    owner: null as string | null,
    allocation: null as string | null,
    deployment: null as string | null,
    privateBmc: true,
    bmcAddress,
    exposed: false,
    serial: diskSerial,
    rack: controllerId,
    version: "3.7.5",
    locked: false,
    architecture: "amd64/generic",
    extraMachine: false,
    pause: undefined as Promise<void> | undefined,
    loseAllocation: false,
    loseDeployment: false,
    invalidBootstrap: false,
    duplicate: false,
    reject: false,
    rejectedCommand: null as string | null,
    rejectedProof: null as string | null,
    prematureRetry: false,
  };
  // Separate, read-only private access evidence. No BMC commands or MAAS token.
  const access = await peer("access.invalid", (request, response) => {
    if (
      request.headers.authorization ||
      request.method !== "GET" ||
      request.url !== "/v1/access/" + controllerId + "/" + systemId
    ) {
      response.writeHead(403).end();
      return;
    }
    response.end(
      JSON.stringify({
        challenge: request.headers["nmt-challenge"],
        controllerId,
        systemId,
        hardwareUuid,
        diskSerial,
        hostId: approval.hostId,
        poolId: approval.poolId,
        privateBmc: state.privateBmc,
        bmcAddress: state.bmcAddress,
        privateApi: true,
        quarantined: false,
        ephemeral: true,
        allocation: state.allocation,
        deployment: state.deployment,
        rejectedCommand: state.rejectedProof,
      }),
    );
  });

  // This peer implements the observed 3.7.5 API. No agent_name in inventory.
  const api = await peer("maas.invalid", async (request, response) => {
    const auth = request.headers.authorization ?? "";
    const fields = Object.fromEntries(
      Array.from(auth.matchAll(/(oauth_\w+)="([^"]+)"/g), ([, key, value]) => [
        key,
        value,
      ]),
    );
    const nonce = fields.oauth_nonce;
    if (
      !auth.startsWith("OAuth ") ||
      !nonce ||
      used.has(nonce) ||
      fields.oauth_version !== "1.0" ||
      fields.oauth_signature_method !== "PLAINTEXT" ||
      fields.oauth_consumer_key !== keys[0] ||
      fields.oauth_token !== keys[1] ||
      fields.oauth_signature !== "%26" + keys[2] ||
      !/^\d{10}$/.test(fields.oauth_timestamp ?? "")
    ) {
      response.writeHead(401).end();
      return;
    }
    used.add(nonce);
    const prefix = "/MAAS/api/2.0/";
    if (!request.url?.startsWith(prefix)) {
      response.writeHead(404).end();
      return;
    }
    const path = request.url.slice(prefix.length);
    function inventory() {
      return {
        system_id: systemId,
        locked: state.locked,
        architecture: state.architecture,
        hardware_uuid: hardwareUuid,
        boot_disk: { serial: state.serial },
        pool: { name: pool },
        node_type: 0,
        power_type: "redfish",
        status_name: state.status,
        owner: state.owner,
        distro_series: state.deployment ? "nmt-ubuntu-2604" : "",
        osystem: state.deployment ? "custom" : "",
      };
    }
    if (request.method === "GET") {
      const reads: Record<string, unknown> = {
        "version/": {
          version: state.version,
          capabilities: ["authenticate-api"],
        },
        "rackcontrollers/": [{ system_id: state.rack, node_type: 4 }],
        "users/?op=whoami": { username: account },
        "machines/": state.extraMachine
          ? [inventory(), { ...inventory(), system_id: "spare1" }]
          : [inventory()],
        ["machines/" + systemId + "/"]: inventory(),
      };
      if (Object.hasOwn(reads, path)) {
        response.end(JSON.stringify(reads[path]));
        return;
      }
    }
    if (
      request.method !== "POST" ||
      !request.headers["content-type"]?.startsWith(
        "application/x-www-form-urlencoded",
      )
    ) {
      response.writeHead(405).end();
      return;
    }
    const form = new URLSearchParams(await text(request));
    // The access peer models an independent command audit. Inventory
    // does not echo agent_name, even if the optional hint was submitted.
    const [operation, command] = form.get("comment")?.split(" ") ?? [];
    if (
      !operation ||
      !command ||
      !/^[\da-f-]{36}$/.test(operation) ||
      !/^[\da-f-]{36}$/.test(command) ||
      command === operation
    ) {
      response.writeHead(400).end();
      return;
    }
    if (state.rejectedCommand && state.rejectedProof !== state.rejectedCommand)
      state.prematureRetry = true;
    if (state.reject) {
      state.rejectedCommand = command;
      response.destroy();
      return;
    }
    if (
      path === "machines/?op=allocate" &&
      form.get("system_id") === systemId &&
      form.get("pool") === pool
    ) {
      if (state.status !== "Ready") state.duplicate = true;
      state.status = "Allocated";
      state.allocation = operation;
      state.owner = account;
      await state.pause;
      if (state.loseAllocation) {
        response.destroy();
        return;
      }
    } else if (
      path === "machines/" + systemId + "/?op=deploy" &&
      operation === state.allocation &&
      form.get("distro_series") === "custom/nmt-ubuntu-2604"
    ) {
      if (state.status !== "Allocated") state.duplicate = true;
      const cloud = Buffer.from(
        form.get("user_data") ?? "",
        "base64",
      ).toString();
      const expected =
        "#cloud-config\nwrite_files:\n  - path: /etc/nmt/existing-host.json\n    permissions: '0600'\n    content: |\n      ";
      try {
        state.invalidBootstrap =
          !cloud.startsWith(expected) ||
          !isDeepStrictEqual(JSON.parse(cloud.slice(expected.length)), {
            ...approval,
            networkPeer,
          });
      } catch {
        state.invalidBootstrap = true;
      }
      if (state.invalidBootstrap) {
        response.writeHead(400).end();
        return;
      }
      state.deployment = operation;
      state.status = "Deploying";
      if (state.loseDeployment) {
        response.destroy();
        return;
      }
    } else {
      response.writeHead(400).end();
      return;
    }
    response.end(JSON.stringify(inventory()));
  }).catch((error) => {
    access.close();
    throw error;
  });
  return {
    state,
    machine,
    credential: keys.join(":"),
    checkLogs(stream: NodeJS.ReadableStream | null) {
      if (!stream) throw new Error("Missing console output stream");
      const sensitive = [
        ...keys,
        candidate.route.signingKey,
        candidate.route.provisionerKey,
      ];
      let tail = "";
      stream.on("data", (chunk: Buffer) => {
        const output = tail + chunk.toString();
        if (sensitive.some((secret) => output.includes(secret)))
          state.exposed = true;
        tail = output.slice(-128);
      });
    },
    review: {
      scope: "disposable-loopback",
      controllerId,
      poolId: approval.poolId,
      account,
      pool,
      bmcAddress,
      networkPeer,
      api: api.route,
      access: access.route,
    },
    close() {
      api.close();
      access.close();
    },
  };
}
