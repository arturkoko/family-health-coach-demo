CREATE TABLE recipes (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), household_id uuid NOT NULL REFERENCES households(id),
  source text NOT NULL, section_key text NOT NULL, UNIQUE (household_id, source, section_key)
);
--> statement-breakpoint
CREATE TABLE recipe_versions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), recipe_id uuid NOT NULL REFERENCES recipes(id),
  content_hash text NOT NULL, payload jsonb NOT NULL, ordinal bigint GENERATED ALWAYS AS IDENTITY,
  created_at timestamptz NOT NULL DEFAULT now(), UNIQUE (recipe_id, content_hash)
);
--> statement-breakpoint
CREATE TABLE foods (
  id text PRIMARY KEY, label text NOT NULL, nutrition jsonb NOT NULL, source text NOT NULL
);
--> statement-breakpoint
CREATE TABLE ingredients (
  recipe_version_id uuid NOT NULL REFERENCES recipe_versions(id), position integer NOT NULL,
  payload jsonb NOT NULL, PRIMARY KEY (recipe_version_id, position)
);
--> statement-breakpoint
CREATE TABLE meal_items (
  meal_id uuid NOT NULL REFERENCES meals(id), position integer NOT NULL, payload jsonb NOT NULL,
  PRIMARY KEY (meal_id, position)
);
--> statement-breakpoint
CREATE TABLE favorites (
  profile_id uuid NOT NULL REFERENCES profiles(id), recipe_id uuid NOT NULL REFERENCES recipes(id), PRIMARY KEY (profile_id,recipe_id)
);
--> statement-breakpoint
CREATE TABLE meal_shares (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(), profile_id uuid NOT NULL REFERENCES profiles(id),
  draft_id uuid NOT NULL REFERENCES coach_drafts(id), recipe_version_id uuid NOT NULL REFERENCES recipe_versions(id),
  payload jsonb NOT NULL, confirmed_meal_id uuid REFERENCES meals(id), declined_at timestamptz, UNIQUE (draft_id,profile_id)
);
