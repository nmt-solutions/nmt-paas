-- Install on the independent custody database, outside application restores.
CREATE TABLE "SecretAuthority" (
  "id" uuid PRIMARY KEY,
  "ownerId" text NOT NULL,
  "projectId" integer NOT NULL,
  "serviceId" uuid NOT NULL,
  "environmentId" uuid NOT NULL,
  "name" text NOT NULL,
  "version" integer NOT NULL CHECK ("version" > 0),
  "keyVersion" integer NOT NULL CHECK ("keyVersion" > 0),
  "consumer" text CHECK ("consumer" IN ('build', 'runtime', 'job')),
  "ciphertext" text,
  "operationId" uuid NOT NULL,
  "changedAt" timestamptz NOT NULL DEFAULT statement_timestamp(),
  "revokedAt" timestamptz,
  CHECK (("revokedAt" IS NULL) = ("ciphertext" IS NOT NULL))
);
CREATE INDEX "secret_authority_scope" ON "SecretAuthority" ("serviceId", "environmentId");

-- Retain the latest grant independently of application restores. A new
-- execution starts private, even when it reuses the same consumer password.
CREATE TABLE "PostgresAccess" (
  "secretId" uuid NOT NULL REFERENCES "SecretAuthority"(id),
  "executionId" uuid NOT NULL,
  version integer NOT NULL CHECK (version > 0),
  addresses text[] NOT NULL CHECK (cardinality(addresses) <= 32),
  "changedAt" timestamptz NOT NULL DEFAULT statement_timestamp(),
  PRIMARY KEY ("secretId", "executionId")
);

-- A separate operator role approves specific quarantined copies after
-- retention review. Cleanup may only update the two receipt timestamps.
CREATE TABLE "ApprovedSecretExposures" (
  id uuid PRIMARY KEY,
  "secretId" uuid NOT NULL REFERENCES "SecretAuthority"(id),
  version integer NOT NULL CHECK (version > 0),
  directory text NOT NULL,
  digest text NOT NULL CHECK (digest ~ '^[0-9a-f]{64}$'),
  "startedAt" timestamptz,
  "removedAt" timestamptz
);
