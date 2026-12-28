CREATE TABLE IF NOT EXISTS public."PreviewExecution" (
  id integer PRIMARY KEY,
  request_id uuid UNIQUE NOT NULL,
  app text NOT NULL,
  owner_id text NOT NULL,
  source text NOT NULL,
  revision text NOT NULL,
  operation text NOT NULL CHECK (operation IN ('deploy','stop')),
  phase text NOT NULL DEFAULT 'queued',
  publication jsonb,
  cleanup jsonb,
  complete boolean NOT NULL DEFAULT false,
  updated timestamptz NOT NULL DEFAULT now()
);
ALTER TABLE public."PreviewExecution"
  ADD COLUMN IF NOT EXISTS pending_result text CHECK (pending_result IN ('live','stopped','failed'));
GRANT SELECT, INSERT, UPDATE ON public."PreviewExecution" TO nmt_app;
