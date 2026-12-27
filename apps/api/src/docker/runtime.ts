import type Docker from "dockerode";
import { joinedRequest } from "@repo/api-sdk/joined-request";
import { Readable } from "node:stream";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";

export class RuntimeUnavailable extends Schema.TaggedError<RuntimeUnavailable>()(
  "RuntimeUnavailable",
  { missing: Schema.Boolean },
) {}

const absent = Schema.is(Schema.Struct({ statusCode: Schema.Literal(404) }));

// Dockerode forwards abortSignal to the HTTP request. Wait for it to settle
// before releasing this operation, including while waiting for headers.
function request<A>(send: (abortSignal: AbortSignal) => Promise<A>) {
  return joinedRequest({
    try: send,
    catch: (error) => new RuntimeUnavailable({ missing: absent(error) }),
  });
}

function runtime(docker: Docker) {
  // The pinned Dockerode implementation accepts an abort signal for info
  // even though the published declaration only lists its callback overload.
  const daemon = docker as Docker & {
    info(options: { abortSignal: AbortSignal }): Promise<unknown>;
  };
  return {
    info: () => request((abortSignal) => daemon.info({ abortSignal })),
    start: (id: string) =>
      request((abortSignal) => docker.getContainer(id).start({ abortSignal })),
    stop: (id: string) =>
      request((abortSignal) =>
        docker.getContainer(id).stop({ t: 5, abortSignal }),
      ),
    logs: (id: string) =>
      Effect.acquireRelease(
        request(async (abortSignal) => {
          const stream = await docker.getContainer(id).logs({
            follow: true,
            stdout: true,
            stderr: true,
            timestamps: true,
            tail: 100,
            abortSignal,
          });
          if (!(stream instanceof Readable))
            throw new Error("Missing log stream");
          if (abortSignal.aborted) stream.destroy();
          return stream;
        }),
        (stream) => Effect.sync(() => stream.destroy()),
        { interruptible: true },
      ),
    images: () =>
      request((abortSignal) => docker.listImages({ all: true, abortSignal })),
    volumes: () =>
      request((abortSignal) => docker.listVolumes({ abortSignal })),
    inspectImage: (id: string) =>
      request(
        (abortSignal) =>
          new Promise<unknown>((resolve, reject) => {
            // Dockerode's image.inspect drops the signal. Use its existing transport
            // with the same request and explicit cancellation while awaiting headers.
            docker.modem.dial(
              {
                path: "/images/" + encodeURIComponent(id) + "/json",
                method: "GET",
                statusCodes: {
                  200: true,
                  404: "no such image",
                  500: "server error",
                },
                abortSignal,
              },
              (error, image) => {
                if (error) reject(error);
                else resolve(image);
              },
            );
          }),
      ),
    removeImage: (id: string) =>
      request((abortSignal) =>
        docker
          .getImage(id)
          .remove({ force: false, noprune: true, abortSignal }),
      ),
    list: () =>
      request((abortSignal) =>
        docker.listContainers({ all: true, abortSignal }),
      ),
    inspect: (id: string) =>
      request((abortSignal) =>
        docker.getContainer(id).inspect({ abortSignal }),
      ),
    remove: (id: string) =>
      request((abortSignal) => {
        const options = { force: true, v: false, abortSignal };
        return docker.getContainer(id).remove(options);
      }),
  };
}

export class RuntimeHost extends Context.Service<
  RuntimeHost,
  ReturnType<typeof runtime>
>()("api/docker/RuntimeHost") {
  static layer(docker: Docker) {
    return Layer.succeed(RuntimeHost, runtime(docker));
  }
}
