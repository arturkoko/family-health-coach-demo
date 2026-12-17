-- Run in the same transaction as the first installed-schema migration.
ALTER DATABASE :"DBNAME" OWNER TO :"USER";
REVOKE ALL ON DATABASE :"DBNAME" FROM health_app;
REVOKE ALL ON SCHEMA public FROM health_app;

ALTER TABLE ingest_batches OWNER TO :"USER";
ALTER TABLE health_daily_metrics OWNER TO :"USER";
ALTER TABLE health_daily_rollups OWNER TO :"USER";
ALTER TABLE workouts OWNER TO :"USER";
ALTER TABLE health_sync_status OWNER TO :"USER";
REVOKE ALL ON ALL TABLES IN SCHEMA public FROM health_app;
REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM health_app;

GRANT CONNECT ON DATABASE :"DBNAME" TO family_health_coach;
GRANT USAGE ON SCHEMA public TO family_health_coach;
GRANT SELECT, INSERT, UPDATE, DELETE ON
  auth_user, auth_session, auth_account, auth_verification,
  households, profiles, devices, session_contexts, connections, idempotency, audit, onboarding_states,
  coach_drafts, goal_versions, goal_ranges, meals, day_status, habit_entries, daily_scorecards, weigh_ins,
  recipes, recipe_versions, foods, ingredients, meal_items, favorites, meal_shares, outbox, scale_observations,
  import_conflicts, equipment, exercises, plans, appointments, participants, calendar_links, sessions, sets,
  workout_links, evening_sessions, evening_answers, reminder_rules, reminder_occurrences, push_subscriptions,
  push_deliveries, ingest_batches, health_daily_metrics, workouts, health_daily_rollups, health_sync_status
  TO family_health_coach;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO family_health_coach;
-- Only the isolated demo mode needs demo_calendar and demo_clocks.
