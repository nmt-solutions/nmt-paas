import { execFile } from "node:child_process";
import { execPath } from "node:process";

/**
 * @param {"tasks" | "apply"} script
 * @param {string[]} args
 * @param {object} input
 * @returns {Promise<{code: number, stdout: string, stderr: string}>}
 */
export function command(script, args, input) {
  return new Promise((resolve, reject) => {
    const child = execFile(
      execPath,
      ["scripts/" + script + ".ts", ...args],
      {
        cwd: new URL("../", import.meta.url),
        env: {},
        timeout: 15000,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        if (error && typeof error.code !== "number") {
          reject(new Error("Command failed to exit normally"));
          return;
        }
        resolve({ code: error?.code ?? 0, stdout, stderr });
      },
    );
    child.stdin.end(JSON.stringify(input));
  });
}
