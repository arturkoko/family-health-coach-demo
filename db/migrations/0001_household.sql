LOCK TABLE ingest_batches, health_daily_metrics, health_daily_rollups, workouts, health_sync_status IN ACCESS EXCLUSIVE MODE;
--> statement-breakpoint
DO $guard$
BEGIN
  IF EXISTS (SELECT FROM ingest_batches)
     OR EXISTS (SELECT FROM health_daily_metrics)
     OR EXISTS (SELECT FROM health_daily_rollups)
     OR EXISTS (SELECT FROM workouts)
     OR (SELECT count(*) FROM health_sync_status) <> 1
     OR EXISTS (SELECT FROM health_sync_status WHERE NOT singleton OR
              num_nonnulls(last_received_at, last_success_at, data_through, last_error) <> 0) THEN
    RAISE EXCEPTION 'Existing health records require an explicit, verified profile assignment';
  END IF;
END;
$guard$;
--> statement-breakpoint
CREATE TABLE auth_user (
  id text PRIMARY KEY, name text NOT NULL, email text UNIQUE NOT NULL, email_verified boolean NOT NULL DEFAULT false,
  image text, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE auth_session (
  id text PRIMARY KEY, expires_at timestamptz NOT NULL, token text UNIQUE NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now(),
  ip_address text, user_agent text, user_id text NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE
);
--> statement-breakpoint
CREATE TABLE auth_account (
  id text PRIMARY KEY, account_id text NOT NULL, provider_id text NOT NULL,
  user_id text NOT NULL REFERENCES auth_user(id) ON DELETE CASCADE,
  access_token text, refresh_token text, id_token text, access_token_expires_at timestamptz,
  refresh_token_expires_at timestamptz, scope text, password text,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE auth_verification (
  id text PRIMARY KEY, identifier text NOT NULL, value text NOT NULL, expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE households (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), auth_user_id text UNIQUE NOT NULL REFERENCES auth_user(id)
);
--> statement-breakpoint
CREATE TABLE profiles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), household_id uuid NOT NULL REFERENCES households(id),
  name text NOT NULL, slot smallint NOT NULL CHECK (slot IN (1, 2)), timezone text NOT NULL DEFAULT 'Europe/Berlin',
  evening_at time NOT NULL DEFAULT '20:30', UNIQUE (household_id, slot), UNIQUE (household_id, id)
);
--> statement-breakpoint
CREATE TABLE devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), household_id uuid NOT NULL REFERENCES households(id),
  token_hash text NOT NULL UNIQUE, default_profile_id uuid NOT NULL, revoked_at timestamptz,
  UNIQUE (household_id, id), FOREIGN KEY (household_id, default_profile_id) REFERENCES profiles(household_id, id)
);
--> statement-breakpoint
CREATE TABLE session_contexts (
  session_id text PRIMARY KEY REFERENCES auth_session(id) ON DELETE CASCADE,
  household_id uuid NOT NULL, device_id uuid NOT NULL, active_profile_id uuid NOT NULL, revision integer NOT NULL DEFAULT 1,
  FOREIGN KEY (household_id, device_id) REFERENCES devices(household_id, id),
  FOREIGN KEY (household_id, active_profile_id) REFERENCES profiles(household_id, id)
);
--> statement-breakpoint
CREATE TABLE connections (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), profile_id uuid NOT NULL REFERENCES profiles(id),
  source text NOT NULL CHECK (source IN ('apple','withings-ha')),
  external_identity text NOT NULL, token_hash text UNIQUE NOT NULL, revoked_at timestamptz,
  UNIQUE (profile_id, id)
);
--> statement-breakpoint
CREATE UNIQUE INDEX connections_active_identity ON connections(source, external_identity) WHERE revoked_at IS NULL;
--> statement-breakpoint
ALTER TABLE ingest_batches DROP CONSTRAINT ingest_batches_payload_hash_key,
  ADD COLUMN profile_id uuid NOT NULL, ADD COLUMN connection_id uuid NOT NULL,
  ADD COLUMN automation text NOT NULL, ADD COLUMN processed_at timestamptz,
  ADD UNIQUE (connection_id, automation, payload_hash), ADD UNIQUE (id, profile_id, connection_id),
  ADD FOREIGN KEY (profile_id, connection_id) REFERENCES connections(profile_id,id);
--> statement-breakpoint
ALTER TABLE health_daily_metrics DROP CONSTRAINT health_daily_metrics_pkey, DROP CONSTRAINT health_daily_metrics_batch_id_fkey,
  ADD COLUMN profile_id uuid NOT NULL, ADD COLUMN connection_id uuid NOT NULL, ADD COLUMN source text NOT NULL,
  ADD COLUMN source_at timestamptz, ADD PRIMARY KEY (profile_id, source, day, metric),
  ADD FOREIGN KEY (profile_id, connection_id) REFERENCES connections(profile_id,id),
  ADD FOREIGN KEY (batch_id, profile_id, connection_id) REFERENCES ingest_batches(id,profile_id,connection_id);
--> statement-breakpoint
ALTER TABLE health_daily_rollups DROP CONSTRAINT health_daily_rollups_pkey,
  ADD COLUMN profile_id uuid NOT NULL REFERENCES profiles(id), ADD PRIMARY KEY (profile_id, day);
--> statement-breakpoint
ALTER TABLE workouts DROP CONSTRAINT workouts_pkey, DROP CONSTRAINT workouts_batch_id_fkey,
  ADD COLUMN profile_id uuid NOT NULL, ADD COLUMN connection_id uuid NOT NULL, ADD PRIMARY KEY (connection_id, external_id),
  ADD FOREIGN KEY (profile_id, connection_id) REFERENCES connections(profile_id,id),
  ADD FOREIGN KEY (batch_id, profile_id, connection_id) REFERENCES ingest_batches(id,profile_id,connection_id);
--> statement-breakpoint
DELETE FROM health_sync_status WHERE singleton;
--> statement-breakpoint
ALTER TABLE health_sync_status DROP COLUMN singleton,
  ADD COLUMN profile_id uuid NOT NULL, ADD COLUMN connection_id uuid PRIMARY KEY,
  ADD FOREIGN KEY (profile_id, connection_id) REFERENCES connections(profile_id,id);
--> statement-breakpoint
CREATE TABLE idempotency (
  profile_id uuid NOT NULL REFERENCES profiles(id), operation text NOT NULL, key text NOT NULL,
  hash text NOT NULL, result jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (profile_id, operation, key)
);
--> statement-breakpoint
CREATE TABLE audit (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  profile_id uuid NOT NULL REFERENCES profiles(id), action text NOT NULL,
  object_id text NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
