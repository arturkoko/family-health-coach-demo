CREATE TABLE equipment (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), household_id uuid NOT NULL REFERENCES households(id), label text NOT NULL,
  loads jsonb NOT NULL, space text NOT NULL DEFAULT '', height_cm integer, UNIQUE (household_id,label)
);
--> statement-breakpoint
CREATE TABLE exercises (
  key text PRIMARY KEY, label text NOT NULL, equipment_label text
);
--> statement-breakpoint
INSERT INTO exercises VALUES ('squat','Kniebeuge',NULL),('pushup','Liegestütz',NULL),('row','Kurzhantelrudern','Kurzhanteln');
--> statement-breakpoint
CREATE TABLE plans (
  profile_id uuid NOT NULL REFERENCES profiles(id), revision integer NOT NULL,
  start_day date NOT NULL, payload jsonb NOT NULL, PRIMARY KEY (profile_id,revision)
);
--> statement-breakpoint
CREATE TABLE appointments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), household_id uuid NOT NULL REFERENCES households(id), profile_id uuid NOT NULL REFERENCES profiles(id),
  starts_at timestamptz NOT NULL, ends_at timestamptz NOT NULL, status text NOT NULL DEFAULT 'proposed',
  revision int NOT NULL DEFAULT 1, CHECK (ends_at>starts_at)
);
--> statement-breakpoint
CREATE TABLE participants (
  appointment_id uuid NOT NULL REFERENCES appointments(id), profile_id uuid NOT NULL REFERENCES profiles(id),
  approval text NOT NULL DEFAULT 'pending', outcome text, PRIMARY KEY (appointment_id,profile_id)
);
--> statement-breakpoint
CREATE TABLE calendar_links (
  appointment_id uuid PRIMARY KEY REFERENCES appointments(id), request_id text NOT NULL UNIQUE, uid text UNIQUE,
  synced jsonb, conflict jsonb, status text NOT NULL DEFAULT 'pending'
);
--> statement-breakpoint
CREATE TABLE demo_calendar (
  uid text PRIMARY KEY, request_id text UNIQUE NOT NULL, starts_at timestamptz NOT NULL, ends_at timestamptz NOT NULL,
  title text NOT NULL DEFAULT 'Training', revision integer NOT NULL DEFAULT 1, canceled_at timestamptz
);
--> statement-breakpoint
CREATE TABLE sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), profile_id uuid NOT NULL REFERENCES profiles(id), day date NOT NULL,
  label text NOT NULL, appointment_id uuid REFERENCES appointments(id), exercise_key text REFERENCES exercises(key),
  completed_at timestamptz, UNIQUE (profile_id,appointment_id)
);
--> statement-breakpoint
CREATE TABLE sets (
  session_id uuid NOT NULL REFERENCES sessions(id), position int NOT NULL,
  load numeric NOT NULL, reps int NOT NULL, reserve int, PRIMARY KEY (session_id,position)
);
--> statement-breakpoint
CREATE TABLE workout_links (
  session_id uuid PRIMARY KEY REFERENCES sessions(id), connection_id uuid NOT NULL, external_id text NOT NULL,
  FOREIGN KEY (connection_id,external_id) REFERENCES workouts(connection_id,external_id), UNIQUE (connection_id,external_id)
);
