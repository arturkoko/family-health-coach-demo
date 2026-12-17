CREATE TABLE ingest_batches (
  id uuid PRIMARY KEY,
  payload_hash text NOT NULL UNIQUE,
  payload jsonb NOT NULL,
  received_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE health_daily_metrics (
  day date NOT NULL,
  metric text NOT NULL,
  value numeric NOT NULL,
  batch_id uuid REFERENCES ingest_batches(id),
  PRIMARY KEY (day, metric)
);
--> statement-breakpoint
CREATE TABLE health_daily_rollups (
  day date PRIMARY KEY,
  steps numeric,
  active_energy numeric
);
--> statement-breakpoint
CREATE TABLE workouts (
  external_id text PRIMARY KEY,
  sport text NOT NULL,
  starts_at timestamptz NOT NULL,
  ends_at timestamptz NOT NULL,
  duration_seconds numeric NOT NULL,
  batch_id uuid REFERENCES ingest_batches(id)
);
--> statement-breakpoint
CREATE TABLE health_sync_status (
  singleton boolean PRIMARY KEY CHECK (singleton),
  last_received_at timestamptz,
  last_success_at timestamptz,
  data_through date,
  last_error text
);
--> statement-breakpoint
INSERT INTO health_sync_status (singleton) VALUES (true);
