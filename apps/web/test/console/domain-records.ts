import { createSocket } from "node:dgram";
import { once } from "node:events";

// Minimal authoritative TXT fixture. No recursion or forwarding.
export async function domainRecords() {
  const records = new Map<string, string[]>();
  let intercept: ((send: () => void) => void) | undefined;
  const server = createSocket("udp4");
  server.bind(0, "127.0.0.1");
  await once(server, "listening");
  server.on("message", (packet, peer) => {
    if (peer.address !== "127.0.0.1" || packet.length < 17) return;
    const labels = [];
    let offset = 12;
    while (packet[offset]) {
      const length = packet[offset++]!;
      if (length > 63) return;
      labels.push(packet.toString("ascii", offset, offset + length));
      offset += length;
    }
    if (offset + 5 > packet.length || packet.readUInt16BE(offset + 1) !== 16)
      return;
    const question = Buffer.from(packet.subarray(0, offset + 5));
    const values = records.get(labels.join(".")) ?? [];
    question.writeUInt16BE(0x8500, 2);
    question.writeUInt16BE(values.length, 6);
    question.writeUInt32BE(0, 8);
    const answers = values.map((value) => {
      const data = Buffer.from(value);
      return Buffer.concat([
        Buffer.from([
          0xc0,
          12,
          0,
          16,
          0,
          1,
          0,
          0,
          0,
          0,
          0,
          data.length + 1,
          data.length,
        ]),
        data,
      ]);
    });
    const send = () =>
      server.send(
        Buffer.concat([question, ...answers]),
        peer.port,
        peer.address,
      );
    if (intercept) {
      intercept(send);
      intercept = undefined;
    } else {
      send();
    }
  });
  return {
    records,
    holdNextReply() {
      return new Promise<() => void>((resolve) => {
        intercept = resolve;
      });
    },
    address: `127.0.0.1:${server.address().port}`,
    async [Symbol.asyncDispose]() {
      server.close();
      await once(server, "close");
    },
  };
}
