import type Docker from "dockerode";
import { addAbortSignal, PassThrough, type Readable } from "node:stream";
import {
  DiagnosticOutput,
  safeDiagnosticError,
} from "../services/diagnostics.js";
import type {
  DeploymentExecutionDependencies,
  DeploymentScope,
} from "./execute-deployment.js";

// The shell reads one line without a terminal. Git's transient config ends
// with this process, before any repository commands can run.
const clone = [
  "IFS= read -r authorization || exit 1",
  "export GIT_TERMINAL_PROMPT=0 GIT_CONFIG_COUNT=1",
  "export GIT_CONFIG_KEY_0=http.https://github.com/.extraheader",
  'export GIT_CONFIG_VALUE_0="Authorization: Basic $authorization"',
  'exec git clone --no-checkout -- "$1" .',
].join("\n");

export function cloneRepository(
  executeCommand: DeploymentExecutionDependencies["executeCommand"],
  container: Docker.Container,
  scope: DeploymentScope,
  source: Awaited<
    ReturnType<DeploymentExecutionDependencies["getCloneSource"]>
  >,
) {
  return executeCommand(
    container,
    ["sh", "-c", clone, "clone", source.url],
    scope,
    undefined,
    "Clone repository",
    source.authorization,
  );
}

/** Production Docker commands with only Docker and log storage as dependencies. */
export const createDockerCommandAdapter = ({
  getDocker,
  createDeploymentLogs,
}: Pick<
  DeploymentExecutionDependencies,
  "getDocker" | "createDeploymentLogs"
>) => {
  async function createBuilderContainer(
    scope: DeploymentScope,
    onAcquired: (container: Docker.Container) => void = () => {},
  ): Promise<Docker.Container> {
    const { deploymentId } = scope;
    try {
      const docker = await getDocker();
      const stream = await docker.pull("node:22-alpine", {
        abortSignal: scope.signal,
      });
      if (scope.signal) addAbortSignal(scope.signal, stream as Readable);
      await new Promise<void>((resolve, reject) => {
        docker.modem.followProgress(stream, (error) => {
          if (error) reject(error);
          else resolve();
        });
      });

      scope.signal?.throwIfAborted();
      const container = await docker.createContainer({
        Image: "node:22-alpine",
        Cmd: ["tail", "-f", "/dev/null"],
        Tty: true,
        WorkingDir: "/app",
        name: `builder-${deploymentId}`,
        Labels: {
          "nmt.deployment-id": String(deploymentId),
          "nmt.artifact": "builder",
        },
      });

      onAcquired(container);

      await container.start({ abortSignal: scope.signal });

      await executeCommand(
        container,
        ["sh", "-c", "apk add --no-cache git docker-cli bash"],
        scope,
        undefined,
        "Prepare builder",
      );

      return container;
    } catch (error) {
      throw safeDiagnosticError(error, "Prepare builder");
    }
  }

  async function executeCommand(
    container: Docker.Container,
    command: string[],
    scope: DeploymentScope,
    workingDir?: string,
    stage = "Container command",
    authorization?: () => Buffer,
  ) {
    try {
      scope.signal?.throwIfAborted();
      const exec = await container.exec({
        abortSignal: scope.signal,
        Cmd: command,
        AttachStdout: true,
        AttachStderr: true,
        AttachStdin: Boolean(authorization),
        Tty: !authorization,
        WorkingDir: workingDir,
      });

      const stream = await exec.start({
        abortSignal: scope.signal,
        hijack: true,
        stdin: Boolean(authorization),
        Tty: !authorization,
      });

      if (scope.signal) addAbortSignal(scope.signal, stream);
      let messages = stream;
      if (authorization) {
        // Non-TTY exec streams have Docker frame headers. Strip them before
        // redacting output, including values split across frames.
        const decoded = new PassThrough();
        exec.modem.demuxStream(stream, decoded, decoded);
        stream.once("end", () => decoded.end());
        stream.once("error", (error) => decoded.destroy(error));
        messages = decoded;
        let bytes: Buffer | undefined;
        try {
          bytes = authorization();
          stream.once("close", () => {
            bytes?.fill(0);
            if (!stream.readableEnded) {
              decoded.destroy(new Error("Repository stream closed"));
            }
          });
          stream.end(bytes, () => bytes?.fill(0));
        } catch (error) {
          bytes?.fill(0);
          decoded.destroy();
          stream.destroy();
          throw error;
        }
      }

      // A builder name describes provenance. The admitted operation selects
      // the log destination, which persistence rechecks on each write.
      const { deploymentId, userId } = scope;
      const containerName = `/builder-${deploymentId}`;

      const output = new DiagnosticOutput();
      const saveOutput = async (message: string) => {
        if (!message) return;
        await createDeploymentLogs({
          deploymentId,
          message,
          createdBy: containerName,
          ownerId: userId,
        });
      };
      try {
        for await (const chunk of messages) {
          await saveOutput(output.write(Buffer.from(chunk)).replace(/\0/g, ""));
        }
        await saveOutput(output.end().replace(/\0/g, ""));
      } finally {
        messages.destroy();
        stream.destroy();
      }

      scope.signal?.throwIfAborted();
      const result = await exec.inspect();

      if (result.ExitCode !== 0) {
        const message = `${stage} failed (exit code ${result.ExitCode}).`;
        console.error(message);
        await createDeploymentLogs({
          deploymentId,
          message,
          createdBy: containerName,
          ownerId: userId,
        });
        throw new Error(message);
      }
    } catch (error) {
      throw safeDiagnosticError(error, stage);
    }
  }
  return { createBuilderContainer, executeCommand };
};
