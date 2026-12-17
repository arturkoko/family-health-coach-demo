CREATE TABLE demo_clocks (
  household_id uuid PRIMARY KEY REFERENCES households(id), now_at timestamptz NOT NULL
);
