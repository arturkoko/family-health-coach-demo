CREATE TABLE outbox (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), profile_id uuid NOT NULL REFERENCES profiles(id),
  purpose text NOT NULL, dedupe text NOT NULL, payload jsonb NOT NULL,
  state text NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','running','done','review')),
  attempts integer NOT NULL DEFAULT 0, available_at timestamptz NOT NULL DEFAULT now(),
  lease_until timestamptz, lease_token uuid, last_error text, UNIQUE (purpose,dedupe)
);
--> statement-breakpoint
CREATE INDEX outbox_ready ON outbox(state,available_at,lease_until);
--> statement-breakpoint
CREATE TABLE scale_observations (
  profile_id uuid NOT NULL REFERENCES profiles(id), connection_id uuid NOT NULL,
  metric text NOT NULL, value numeric NOT NULL, observed_at timestamptz NOT NULL,
  PRIMARY KEY (connection_id,metric), FOREIGN KEY (profile_id,connection_id) REFERENCES connections(profile_id,id)
);
--> statement-breakpoint
CREATE TABLE import_conflicts (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  profile_id uuid NOT NULL REFERENCES profiles(id), connection_id uuid NOT NULL, batch_id uuid NOT NULL,
  day date NOT NULL, metric text NOT NULL, detected_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (batch_id,profile_id,connection_id) REFERENCES ingest_batches(id,profile_id,connection_id)
);
