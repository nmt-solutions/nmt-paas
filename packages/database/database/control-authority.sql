-- Install on an independent cluster outside management and Redis backups.
-- Only the offline recovery role writes. Coordinators get SELECT only.
CREATE TABLE "ControlAuthority" (
  singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
  epoch uuid NOT NULL UNIQUE,
  previous uuid,
  activation uuid NOT NULL,
  -- Never place the roots or the offline proof key in either database.
  "rootProof" text NOT NULL,
  phase text NOT NULL CHECK (phase IN ('active','fenced','sealed')),
  checkpoint uuid,
  "changedAt" timestamptz NOT NULL DEFAULT clock_timestamp()
);

-- Register only independently verified idle inventories. Keep evidence in
-- protected storage, with a non-secret reference and one review per epoch.
CREATE TABLE "NodeRecoveryReviews" (
  epoch uuid NOT NULL,
  "nodeId" uuid NOT NULL,
  "hostId" text NOT NULL,
  "bundleDigest" text NOT NULL,
  "publicKey" text NOT NULL,
  revision integer NOT NULL,
  evidence uuid NOT NULL UNIQUE,
  reviewer name NOT NULL DEFAULT session_user,
  "reviewedAt" timestamptz NOT NULL DEFAULT clock_timestamp(),
  PRIMARY KEY(epoch,"nodeId")
);
