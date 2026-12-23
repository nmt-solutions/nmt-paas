import "server-only";
import { createHash } from "node:crypto";
import { lstat, open, realpath, unlink } from "node:fs/promises";
import { isAbsolute, join } from "node:path";
import { SecretError } from "./secret-custody";

// Only the cleanup operator writes to this private quarantine. Names come
// from immutable approval UUIDs. Never follow links or enumerate a directory.
export async function removeApprovedCopy(
  directory: string,
  approval: { id: string; digest: string },
) {
  if (!isAbsolute(directory) || (await realpath(directory)) !== directory) {
    throw new SecretError({ status: 409 });
  }
  const path = join(directory, approval.id);
  const initial = await lstat(path, { bigint: true }).catch(
    (error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return undefined;
    },
  );
  if (!initial) return;
  if (!initial.isFile() || initial.nlink !== 1n)
    throw new SecretError({ status: 409 });
  const file = await open(path, "r");
  const hash = createHash("sha256");
  try {
    for await (const chunk of file.createReadStream({ autoClose: false })) {
      hash.update(chunk);
    }
  } finally {
    await file.close();
  }
  const current = await lstat(path, { bigint: true });
  if (
    !current.isFile() ||
    initial.dev !== current.dev ||
    initial.ino !== current.ino ||
    initial.ctimeNs !== current.ctimeNs ||
    hash.digest("hex") !== approval.digest
  ) {
    throw new SecretError({ status: 409 });
  }
  await unlink(path);
}
