# Deployment configuration and image credentials

Imported numeric apps have no inferred service type, environment instance
or secret consumer. The console no longer collects project values at import
or in app settings. Only owners with saved project values see the list
of names. Removing the last value hides the list.
Older API submissions still store encrypted project values and retain their
original dispatch fingerprint and replay behavior. No prefix makes a value
public. Install, build, runtime and image recovery receive none of these
values. Use [production service settings](scoped-secrets.md) for independent
public configuration and private bindings.

The worker retains the existing 32-byte hex `ENV_ENCRYPTION_KEY` and
AES-256-GCM `iv:authTag:ciphertext` format for legacy diagnostic redaction.
An adopted image or runtime may still print a value from a past deployment.
Redaction is scoped to the active owner, project and deployment environment.
The worker never joins the service secrets or frontend configuration tables
to this path. Changes do not scrub previously published artifacts or alter
running containers. Review historical exposure separately before reuse.

Each repository fetch can supply the installation credential once to the
temporary clone process through a non-terminal input stream. The worker
validates the GitHub location and supplies a host-scoped HTTP header through transient Git
configuration. The credential stays out of the URL, command, Docker exec
metadata and saved Git configuration. The worker skips the default branch
checkout during clone. It checks out the recorded revision only after
the authenticated process exits. The worker keeps registry access separate.

After the recorded revision has been built, the worker removes `/app/.git`,
including the clone URL, repository config, reflogs, and nested metadata, before
committing an image. This happens at the repository root even for a subdirectory
app. Source files, dependencies, and build output remain available for startup.
Git-dependent startup commands must use version information generated during
build instead. Failure at `Remove build credentials` prevents image commit and
runtime creation, marks the attempt failed, rejects delivery for the existing
retry policy, removes the temporary builder, and leaves the previous runtime
serving. Check the builder filesystem's permissions when this stage fails.

Private values intentionally supplied by customers in repository files or
commands can still reach artifacts. Keep credentials out of those sources.
Real image inspection, isolated build delivery and cache verification
remain separate work.

## Verification

From the repository root, with installed dependencies:

```sh
npm run build --workspace=@repo/database --workspace=@repo/redis
npm test --workspace=worker
TEST_DATABASE_URL=postgresql://fixture@127.0.0.1:55466/postgres npm run test:environment --workspace=worker
TEST_DATABASE_URL=postgresql://fixture@127.0.0.1:55466/postgres npm run test:diagnostics --workspace=worker
TEST_DATABASE_URL=postgresql://fixture@127.0.0.1:55466/postgres npm run test:repository --workspace=worker
npm run lint --workspace=worker
npm run check-types --workspace=worker
npm run check-types:test --workspace=worker
npx turbo run build --filter=worker
```

Use a disposable local PostgreSQL server whose fixture user can create/drop
databases. The environment workflow creates a unique database and applies every
ordered development migration. It supplies synthetic legacy values,
including a name with a public prefix, and observes the builder, committed
filesystem, subdirectory runtime, image reuse and recovery. The repository
test observes clone authentication on the input stream and checks that
the credential is absent from Docker request metadata. The diagnostics
workflow checks redaction even when the source prints a legacy value.

PostgreSQL persistence is real. Docker command transport, filesystem snapshots,
build artifacts, and application responses in these workflows are deterministic
fixtures. They do not prove real Docker image/layer contents, container startup,
GitHub, registry publication, or Redis/BullMQ delivery. Without
`TEST_DATABASE_URL`, the PostgreSQL workflows explicitly skip.

The existing `npm run test:docker --workspace=worker` is an opt-in real-daemon
preparation/clone-failure smoke check; it does not cover a successful credential
removal/build/runtime workflow. On this Windows implementation host it failed at
`connect ENOENT //./pipe/docker_engine`. Real-daemon image/layer inspection and
runtime configuration verification remain checks to perform on a Docker-enabled
disposable host.
