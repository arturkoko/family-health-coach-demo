CREATE TABLE evening_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), profile_id uuid NOT NULL REFERENCES profiles(id), day date NOT NULL,
  due_at timestamptz NOT NULL, conversation_id uuid NOT NULL DEFAULT gen_random_uuid(), revision integer NOT NULL DEFAULT 1,
  state text NOT NULL DEFAULT 'open', delivery text NOT NULL DEFAULT 'pending', answers jsonb NOT NULL DEFAULT '{}',
  UNIQUE (profile_id,day)
);
--> statement-breakpoint
CREATE TABLE evening_answers (
  session_id uuid NOT NULL REFERENCES evening_sessions(id), answer_id uuid NOT NULL, step text NOT NULL,
  payload jsonb NOT NULL, PRIMARY KEY (session_id,answer_id)
);
--> statement-breakpoint
CREATE TABLE reminder_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), profile_id uuid NOT NULL REFERENCES profiles(id),
  kind text NOT NULL, config jsonb NOT NULL, UNIQUE (profile_id,kind)
);
--> statement-breakpoint
CREATE TABLE reminder_occurrences (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), rule_id uuid NOT NULL REFERENCES reminder_rules(id),
  profile_id uuid NOT NULL REFERENCES profiles(id), day date NOT NULL, due_at timestamptz NOT NULL,
  state text NOT NULL DEFAULT 'open', snooze_count integer NOT NULL DEFAULT 0, UNIQUE(rule_id,day)
);
--> statement-breakpoint
CREATE TABLE push_subscriptions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), device_id uuid NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
  endpoint_hash text NOT NULL UNIQUE, subscription jsonb NOT NULL, created_at timestamptz NOT NULL DEFAULT now()
);
--> statement-breakpoint
CREATE TABLE push_deliveries (
  job_id uuid NOT NULL REFERENCES outbox(id), device_id uuid NOT NULL REFERENCES devices(id),
  status text NOT NULL, PRIMARY KEY (job_id,device_id)
);
