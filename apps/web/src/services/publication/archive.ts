import { lstat, mkdir, readdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { gunzipSync } from "node:zlib";

const invalid = () => new Error("Unsafe archive");
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const empty = Buffer.alloc(512);

function field(bytes: Buffer) {
  const end = bytes.indexOf(0);
  if (end < 0) return utf8.decode(bytes);
  if (bytes.subarray(end).some((byte) => byte !== 0)) throw invalid();
  return utf8.decode(bytes.subarray(0, end));
}

function octal(bytes: Buffer) {
  // POSIX permits NUL and space in either order after the checksum.
  const digits = utf8.decode(bytes).replaceAll("\0", " ").trim();
  if (!/^[0-7]+$/.test(digits)) throw invalid();
  return Number.parseInt(digits, 8);
}

function pathParts(path: string, image = false) {
  const parts = path.split("/");
  // Debian records architecture-qualified package names. Only the virtual
  // image inspector sees these names. Source extraction still rejects ':'.
  const packageRecord =
    image &&
    /^var\/lib\/dpkg\/info\/[a-z0-9][a-z0-9+.-]*:amd64\.[a-z0-9-]+$/.test(path);
  if (
    path.length > 4096 ||
    parts.length > 128 ||
    parts.some(
      (part) =>
        !part ||
        part === "." ||
        /[. ]$|[\\\p{Cc}]/u.test(part) ||
        (part.includes(":") && !packageRecord) ||
        /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(part),
    )
  )
    throw invalid();
  return parts;
}

// Only accept the PAX fields used for long names, timestamps and the Git
// archive comment. Size and sparse overrides would change the byte boundary.
function pax(data: Buffer, global: boolean) {
  if (data.length > 16384) throw invalid();
  const fields = new Map<string, string>();
  while (data.length) {
    const space = data.indexOf(32);
    if (space <= 0 || space > 5) throw invalid();
    const length = Number(utf8.decode(data.subarray(0, space)));
    if (
      !Number.isInteger(length) ||
      length <= space + 2 ||
      length > data.length ||
      data[length - 1] !== 10
    )
      throw invalid();
    const record = utf8.decode(data.subarray(space + 1, length - 1));
    const index = record.indexOf("=");
    const key = record.slice(0, index);
    if (
      index < 1 ||
      fields.has(key) ||
      !(
        global ? ["comment"] : ["path", "linkpath", "mtime", "atime", "ctime"]
      ).includes(key)
    )
      throw invalid();
    fields.set(key, record.slice(index + 1));
    data = data.subarray(length);
  }
  return fields;
}

// Validate the entire tar before materializing anything. No tar entry can
// select a disk destination or create a filesystem link.
export function readArchive(raw: Buffer, layerLinks?: Set<string>) {
  const entries = new Map<
    string,
    { data: Buffer; executable: boolean; link?: string }
  >();
  const directories = new Set<string>();
  const names = new Set<string>();
  let extended: Map<string, string> | undefined;
  if (raw.length % 512 !== 0) throw invalid();
  for (let offset = 0; offset < raw.length; ) {
    const header = raw.subarray(offset, offset + 512);
    if (header.equals(empty)) {
      if (
        extended ||
        raw.length - offset < 1024 ||
        raw.subarray(offset).some((byte) => byte !== 0)
      )
        throw invalid();
      return entries;
    }
    let sum = 0;
    for (const [index, byte] of header.entries()) {
      sum += index >= 148 && index < 156 ? 32 : byte;
    }
    if (
      sum !== octal(header.subarray(148, 156)) ||
      field(header.subarray(257, 263)) !== "ustar"
    )
      throw invalid();
    const size = octal(header.subarray(124, 136));
    offset += 512;
    const data = raw.subarray(offset, offset + size);
    offset += Math.ceil(size / 512) * 512;
    if (data.length !== size) throw invalid();
    const type = header[156] || 48;
    if (type === 120 || type === 103) {
      if (extended) throw invalid();
      const fields = pax(data, type === 103);
      if (type === 120) extended = fields;
      continue;
    }
    const prefix = field(header.subarray(345, 500));
    const base = field(header.subarray(0, 100));
    const path = extended?.get("path") ?? (prefix ? prefix + "/" + base : base);
    const link = extended?.get("linkpath") ?? field(header.subarray(157, 257));
    extended = undefined;
    const directory = type === 53;
    const name = directory ? path.replace(/\/$/, "") : path;
    const parts = pathParts(name, layerLinks !== undefined);
    if (
      names.has(name) ||
      names.size >= 100000 ||
      (type !== 48 && size) ||
      layerLinks?.has(name)
    )
      throw invalid();
    names.add(name);
    parts.pop();
    let parent = "";
    for (const part of parts) {
      parent = parent ? parent + "/" + part : part;
      if (entries.has(parent) || layerLinks?.has(parent)) throw invalid();
      directories.add(parent);
    }
    if (directory) {
      directories.add(name);
      continue;
    }
    if (directories.has(name)) throw invalid();
    if (type === 50 && layerLinks) {
      // Keep links virtual. Reject absolute targets and climbs out of the root.
      let descended = false;
      for (const part of link.split("/")) {
        if (part === "..") {
          if (descended || !parts.pop()) throw invalid();
        } else if (part !== ".") {
          descended = true;
          pathParts(part);
        }
      }
      layerLinks.add(name);
      entries.set(name, { data, executable: false, link });
      continue;
    }
    if (type !== 48 || link) throw invalid();
    entries.set(name, {
      data,
      executable: !!(octal(header.subarray(100, 108)) & 0o111),
    });
  }
  throw invalid();
}

export async function extractSource(
  compressed: Buffer,
  directory: string,
  destination: string,
) {
  const entries = readArchive(
    gunzipSync(compressed, { maxOutputLength: 256 * 1024 * 1024 }),
  );
  const root = directory
    .split("/")
    .filter((part) => part && part !== ".")
    .join("/");
  if (directory.startsWith("/")) throw invalid();
  if (root) pathParts(root);
  const wrapper = entries.keys().next().value?.split("/")[0];
  const prefix = wrapper + "/" + (root ? root + "/" : "");
  const selected = [...entries].filter(([name]) => name.startsWith(prefix));
  if (
    !selected.length ||
    [...entries.keys()].some((name) => !name.startsWith(wrapper + "/"))
  )
    throw invalid();
  // The parent is private to the broker. Never merge into an existing tree
  // where a previous occupant could have left a link along the write path.
  await mkdir(destination, { recursive: true, mode: 0o700 });
  if (
    !(await lstat(destination)).isDirectory() ||
    (await readdir(destination)).length
  )
    throw invalid();
  for (const [path, file] of selected) {
    const target = join(destination, path.slice(prefix.length));
    await mkdir(dirname(target), { recursive: true, mode: 0o700 });
    await writeFile(target, file.data, {
      flag: "wx",
      mode: file.executable ? 0o700 : 0o600,
    });
  }
  return selected.map(([path]) => path.slice(prefix.length));
}
