CREATE TABLE onboarding_states (
  profile_id uuid PRIMARY KEY REFERENCES profiles(id), answers jsonb NOT NULL DEFAULT '{}', revision integer NOT NULL DEFAULT 1
);
--> statement-breakpoint
CREATE TABLE coach_drafts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), profile_id uuid NOT NULL REFERENCES profiles(id),
  session_id text NOT NULL, context_revision integer NOT NULL, kind text NOT NULL,
  payload jsonb NOT NULL, payload_hash text NOT NULL, revision integer NOT NULL DEFAULT 1,
  expires_at timestamptz NOT NULL, accepted_at timestamptz, result jsonb
);
--> statement-breakpoint
CREATE TABLE goal_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), profile_id uuid NOT NULL REFERENCES profiles(id),
  effective_from date NOT NULL, payload jsonb NOT NULL, draft_id uuid UNIQUE REFERENCES coach_drafts(id),
  ordinal bigint GENERATED ALWAYS AS IDENTITY, created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (profile_id, id)
);
--> statement-breakpoint
CREATE INDEX goal_versions_by_day ON goal_versions(profile_id, effective_from DESC, ordinal DESC);
--> statement-breakpoint
CREATE TABLE goal_ranges (
  goal_version_id uuid NOT NULL REFERENCES goal_versions(id), metric text NOT NULL,
  minimum numeric, maximum numeric, PRIMARY KEY (goal_version_id, metric), CHECK (minimum <= maximum)
);
--> statement-breakpoint
CREATE TABLE meals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), profile_id uuid NOT NULL REFERENCES profiles(id), day date NOT NULL,
  label text NOT NULL, payload jsonb NOT NULL, revision integer NOT NULL DEFAULT 1, canceled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE INDEX meals_by_day ON meals(profile_id, day) WHERE canceled_at IS NULL;
--> statement-breakpoint
CREATE TABLE day_status (
  profile_id uuid NOT NULL REFERENCES profiles(id), day date NOT NULL, closed boolean NOT NULL DEFAULT false,
  PRIMARY KEY (profile_id, day)
);
--> statement-breakpoint
CREATE TABLE habit_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), profile_id uuid NOT NULL REFERENCES profiles(id), day date NOT NULL,
  kind text NOT NULL CHECK (kind IN ('water','creatine')), amount numeric NOT NULL CHECK (amount > 0),
  created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE daily_scorecards (
  profile_id uuid NOT NULL REFERENCES profiles(id), day date NOT NULL, goal_version_id uuid, payload jsonb NOT NULL,
  revision integer NOT NULL DEFAULT 1, calculated_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (profile_id, day), FOREIGN KEY (profile_id, goal_version_id) REFERENCES goal_versions(profile_id,id)
);
--> statement-breakpoint
CREATE TABLE weigh_ins (
  profile_id uuid NOT NULL REFERENCES profiles(id), connection_id uuid NOT NULL, measurement_id text NOT NULL,
  metric text NOT NULL, value numeric NOT NULL, measured_at timestamptz NOT NULL, observed_at timestamptz NOT NULL,
  PRIMARY KEY (connection_id, measurement_id, metric),
  FOREIGN KEY (profile_id, connection_id) REFERENCES connections(profile_id,id)
);
