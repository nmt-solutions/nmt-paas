import { Buffer } from "node:buffer";
import { stdin } from "node:process";

// Bound the launcher's input separately from the compact JSON payload.
// A malformed byte must not turn into a different, accepted request.
export async function readConsoleInput(maxBytes = 20_000) {
  const chunks = [];
  let size = 0;
  for await (const chunk of stdin) {
    size += chunk.length;
    if (size > maxBytes) throw new Error("Console input is too large.");
    chunks.push(chunk);
  }
  return new TextDecoder("utf-8", { fatal: true }).decode(
    Buffer.concat(chunks),
  );
}
