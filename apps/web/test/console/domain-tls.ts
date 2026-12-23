import { execFileSync } from "node:child_process";
import { createHash, X509Certificate } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

// A fresh test-only leaf. Trust its public key in one browser process only.
export function domainTLS(
  names: readonly string[] = ["shop.customer.test"],
  parent = tmpdir(),
) {
  const dir = mkdtempSync(join(parent, "nmt-domain-"));
  try {
    const gitOpenSSL = "C:/Program Files/Git/usr/bin/openssl.exe";
    const openssl =
      process.platform === "win32" && existsSync(gitOpenSSL)
        ? gitOpenSSL
        : "openssl";
    execFileSync(
      openssl,
      [
        "req",
        "-x509",
        "-newkey",
        "rsa:2048",
        "-nodes",
        "-days",
        "1",
        "-subj",
        `/CN=${names[0]}`,
        "-addext",
        "subjectAltName=" + names.map((name) => `DNS:${name}`).join(","),
        "-keyout",
        "key.pem",
        "-out",
        "cert.pem",
      ],
      { cwd: dir, windowsHide: true, stdio: "ignore" },
    );
    const cert = readFileSync(join(dir, "cert.pem"));
    const key = readFileSync(join(dir, "key.pem"));
    const publicKey = new X509Certificate(cert).publicKey.export({
      type: "spki",
      format: "der",
    });
    return {
      cert,
      key,
      pin: createHash("sha256").update(publicKey).digest("base64"),
    };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
