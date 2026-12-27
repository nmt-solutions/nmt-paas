CREATE TABLE IF NOT EXISTS nmt_web_preview_7c7376b."PreviewTarget" (
  name text PRIMARY KEY,
  source text NOT NULL,
  port integer NOT NULL CHECK (port BETWEEN 18100 AND 18199),
  version uuid NOT NULL,
  stamp bigint NOT NULL,
  received timestamptz NOT NULL,
  active_id integer
);

CREATE TABLE IF NOT EXISTS nmt_web_preview_7c7376b."PreviewRelease" (
  id integer GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  request_id uuid UNIQUE NOT NULL,
  name text NOT NULL REFERENCES nmt_web_preview_7c7376b."PreviewTarget"(name),
  owner_id text NOT NULL,
  source text NOT NULL,
  operation text NOT NULL CHECK (operation IN ('deploy','stop')),
  phase text NOT NULL DEFAULT 'queued' CHECK (phase IN ('queued','cloning','installing','building','starting','live','stopped','failed')),
  created_at timestamptz NOT NULL DEFAULT now(),
  dispatched_at timestamptz,
  finished_at timestamptz,
  verdict text CHECK (verdict IN ('passed','failed')),
  reviewed_by text,
  reviewed_at timestamptz
);

CREATE UNIQUE INDEX IF NOT EXISTS preview_one_active_operation
  ON nmt_web_preview_7c7376b."PreviewRelease" (name) WHERE finished_at IS NULL;
CREATE INDEX IF NOT EXISTS preview_release_history
  ON nmt_web_preview_7c7376b."PreviewRelease" (name,id DESC);
