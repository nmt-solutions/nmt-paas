import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:https";
import { connect } from "node:tls";
import { test } from "node:test";
import * as Effect from "effect/Effect";
import { probePlatformURL } from "../src/services/platform-url";
import { domainTLS } from "../test/console/domain-tls";

test("an authorized origin gets one pinned HTTPS request, never a redirect or private connection", async (t) => {
  const tls = domainTLS();
  const received: string[] = [];
  let status = 200;
  const server = createServer(tls, (req, res) => {
    received.push(`${req.method} ${req.headers.host}${req.url}`);
    res
      .writeHead(status, { location: "http://169.254.169.254/metadata" })
      .end();
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => {
    server.closeAllConnections();
    server.close();
  });
  const address = server.address();
  assert.ok(address && typeof address !== "string");
  const domain = "shop.customer.test";
  const url = "https://shop.customer.test/";
  const pin = "2401:db8:54::1";
  const policy = {
    consoleHost: "console.customer.test",
    hostedZone: "apps.example.test",
    reservedZones: [],
    publicIngress: [pin],
  };
  let answers = [pin];
  const connections: string[] = [];
  const network = {
    lookup: async () => {
      const result = answers;
      answers = ["127.0.0.1"];
      return result;
    },
    connect: (ip: string, servername: string) => {
      connections.push(ip);
      // Only a loopback socket exists, regardless of the synthetic DNS answer.
      return connect({
        host: "127.0.0.1",
        port: address.port,
        servername,
        ca: tls.cert,
      });
    },
  };
  const probe = (value = url, approved = domain) =>
    Effect.runPromise(probePlatformURL(value, approved, policy, network));
  assert.equal(await probe(), true);
  assert.equal(await probe(), false);
  status = 302;
  answers = [pin];
  assert.equal(await probe(), false);
  for (const host of [
    "127.1",
    "2130706433",
    "0x7f000001",
    "0177.0.0.1",
    "[::1]",
    "[::ffff:127.0.0.1]",
    "user@shop.customer.test",
    "console.customer.test",
    "customer.test",
    "app.apps.example.test",
    "shop.customer.test:3000",
    "shop.customer.test.",
    "xn--a.customer.test",
    "%31%32%37.1",
  ]) {
    answers = [pin];
    assert.equal(await probe("https://" + host + "/", host), false, host);
  }
  for (const value of [
    "https://other.customer.test/",
    "http://shop.customer.test/",
    url + "?key=unsafe",
    url + "\\other.test/",
  ]) {
    answers = [pin];
    assert.equal(await probe(value), false, value);
  }
  for (const address of [
    "0.0.0.0",
    "127.0.0.1",
    "10.1.2.3",
    "100.64.0.1",
    "172.17.0.1",
    "192.168.1.1",
    "169.254.169.254",
    "::1",
    "::ffff:7f00:1",
    "fd00:ec2::254",
    "fe80::1%4",
    "64:ff9b::7f00:1",
    "2002:7f00:1::",
    "2001:db8::1",
    "2401:db8:54::2",
  ]) {
    // Even an accidentally configured private pin must fail the public check.
    if (address !== "2401:db8:54::2") policy.publicIngress.push(address);
    answers = [pin, address];
    assert.equal(await probe(), false, address);
  }
  assert.deepEqual(connections, [pin, pin]);
  assert.deepEqual(received, [
    "HEAD shop.customer.test/",
    "HEAD shop.customer.test/",
  ]);
});
