import { createConnection } from "node:net";

// Forced SSH command. No shell arguments, other sockets or credentials.
const channel = createConnection("/run/nmt-link/bridge.sock");
channel.on("error", () => process.exit(1));
process.stdout.on("error", () => channel.destroy());
process.stdin.on("error", () => channel.destroy());
channel.once("close", () => process.stdin.destroy());
process.stdin.pipe(channel).pipe(process.stdout);
