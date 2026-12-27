import "server-only";
import { createPublicKey, type KeyObject } from "node:crypto";
import * as Effect from "effect/Effect";
import { database } from "@repo/database";
import {
  decodeExecution,
  type ExecutionCommand,
} from "@repo/api-sdk/node-execution";
import { releaseBrokerServer } from "../../../../api/src/router/v1/release-broker.router";
import { listenLoopback } from "../attachment-listeners";
import { SecretRoot, withGuestInputs } from "../scoped-secrets";
import { SecretCustody } from "../secret-custody";
import { currentBuild } from "./authority";
import { imageBroker } from "./image-broker";
import { releaseManager, type ManagementAdapters, type Solve } from "./manager";

type Options = ManagementAdapters & {
  verificationKey: string;
  identity?: KeyObject;
  attach?: (
    prepare: (input: ExecutionCommand, peer: Attachment) => Promise<unknown>,
  ) => Promise<void>;
  port?: number;
  pullBearer: Parameters<typeof imageBroker>[0]["pullBearer"];
};
type Image = NonNullable<
  Effect.Success<ReturnType<ReturnType<typeof imageBroker>>>
>;
type Attachment = {
  // The reviewed tunnel supplies both identity and the handle for this
  // exact execution. Neither can be declared in a console request.
  publicKey: string;
  signal: AbortSignal;
} & (
  | { solve: Solve }
  | {
      stage: (scope: ExecutionCommand, image: Image) => Promise<void>;
      seal: (
        scope: ExecutionCommand,
        inputs: ReadonlyMap<string, Buffer>,
        signal: AbortSignal,
      ) => Promise<void>;
    }
);

const unavailable = () => new Error("Private release unavailable");

// Process boundary for the private management service. Only signed context
// requests cross HTTP. The provisioner's typed attachment receives the
// image and temporary mounts directly, never a bearer or an HTTP URL.
export async function startReleaseBroker(options: Options) {
  const key = createPublicKey({
    key: Buffer.from(options.verificationKey, "base64"),
    type: "spki",
    format: "der",
  });
  if (
    key.asymmetricKeyType !== "ed25519" ||
    key.equals(createPublicKey(options.sourceKey)) ||
    key.equals(createPublicKey(options.publisherKey)) ||
    (options.identity &&
      (options.identity.equals(options.sourceKey) ||
        options.identity.equals(options.publisherKey))) ||
    !options.pullBearer
  )
    throw unavailable();
  const lifetime = new AbortController();
  const manager = releaseManager(options);
  const pull = imageBroker({
    pullBearer: options.pullBearer,
    request: options.registryRequest ?? options.request,
  });
  const { server, drain } = releaseBrokerServer(
    options.verificationKey,
    (request, signal) =>
      Effect.runPromise(manager.context(request), {
        signal: AbortSignal.any([lifetime.signal, signal]),
      }),
    options.identity,
  );
  const active = new Set<Promise<unknown>>();
  let closing: Promise<void> | undefined;
  function close() {
    closing ??= (async () => {
      lifetime.abort();
      await drain();
      await Effect.runPromise(manager.close);
      await Promise.allSettled(active);
    })();
    return closing;
  }
  async function prepare(input: ExecutionCommand, peer: Attachment) {
    const scope = decodeExecution(input);
    const signal = AbortSignal.any([lifetime.signal, peer.signal]);
    signal.throwIfAborted();
    if (scope.workload === "build") {
      if (!("solve" in peer)) throw unavailable();
      const identity = await database.transaction(async (tx) => {
        const grant = await currentBuild(tx, scope, scope);
        return grant.publicKey;
      });
      if (identity !== peer.publicKey) throw unavailable();
      const receipt = await Effect.runPromise(
        manager.build(scope, (handoff) => peer.solve(handoff)),
        { signal },
      );
      if (!receipt) throw unavailable();
      return receipt;
    }
    if (!("stage" in peer) || !("seal" in peer)) throw unavailable();
    const image = await Effect.runPromise(pull(scope, peer.publicKey), {
      signal,
    });
    if (!image) throw unavailable();
    // Finish the bulk transfer before opening the one-use secret grant.
    // withGuestInputs checks the assignment and custody again after staging.
    await peer.stage(scope, image);
    signal.throwIfAborted();
    const handoff = withGuestInputs(scope, peer.publicKey, (inputs, abort) =>
      peer.seal(scope, inputs, abort),
    ).pipe(
      Effect.provide(SecretRoot.layer),
      Effect.provide(SecretCustody.layer),
      Effect.timeout("5 seconds"),
    );
    const result = await Effect.runPromiseExit(handoff, { signal });
    if (result._tag === "Failure") throw unavailable();
    return null;
  }
  function handoff(input: ExecutionCommand, peer: Attachment) {
    if (lifetime.signal.aborted) throw unavailable();
    const work = prepare(input, peer);
    active.add(work);
    return work.finally(() => active.delete(work));
  }
  try {
    // Do not advertise a ready broker while the private bridge is starting.
    await options.attach?.(handoff);
    const { port } = await listenLoopback(
      server,
      lifetime.signal,
      "127.0.0.1",
      options.port,
    );
    return {
      origin: "http://127.0.0.1:" + port,
      prepare: handoff,
      close,
      [Symbol.asyncDispose]: close,
    };
  } catch {
    await close();
    throw unavailable();
  }
}
