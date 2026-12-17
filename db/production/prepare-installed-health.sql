-- Run inside the same transaction as migrations 0001 onward, as the database administrator.
LOCK TABLE ingest_batches, health_daily_metrics, health_daily_rollups, workouts, health_sync_status IN ACCESS EXCLUSIVE MODE;

DO $guard$
DECLARE
  observed_columns text[];
  installed record;
BEGIN
  IF current_database() <> 'health_data' AND current_database() !~ '^fhc_restorecheck_[a-z0-9_]+$' THEN
    RAISE EXCEPTION 'Unexpected database for the installed Health schema migration';
  END IF;
  FOR installed IN SELECT * FROM (VALUES
    ('ingest_batches', 'id,received_at,automation_name,automation_id,session_id,aggregation,period,payload_sha256,payload,status,attempts,processing_started_at,processed_at,error'),
    ('health_daily_metrics', 'day,metric_name,unit,total,minimum,average,maximum,last_value,details,source,batch_id,updated_at'),
    ('health_daily_rollups', 'day,status,steps,active_energy_kcal,exercise_minutes,stand_hours,walking_running_km,resting_heart_rate_bpm,heart_rate_variability_ms,vo2_max,weight_kg,body_fat_percent,lean_body_mass_kg,sleep_hours,sleep_core_hours,sleep_deep_hours,sleep_rem_hours,workout_count,workout_minutes,strength_workouts,evening_walks,last_sync_at'),
    ('workouts', 'source_workout_id,name,start_at,end_at,duration_seconds,active_energy_kcal,distance_km,location,is_indoor,heart_rate_min,heart_rate_avg,heart_rate_max,raw,batch_id,updated_at'),
    ('health_sync_status', 'singleton,last_received_at,last_processed_at,last_error_at,last_error')
  ) AS schema_details(table_name,columns)
  LOOP
    SELECT array_agg(column_name::text ORDER BY ordinal_position) INTO observed_columns
      FROM information_schema.columns WHERE table_schema='public' AND table_name=installed.table_name;
    IF observed_columns IS DISTINCT FROM string_to_array(installed.columns,',') THEN
      RAISE EXCEPTION 'Installed Health table differs from the verified schema: %', installed.table_name;
    END IF;
  END LOOP;
  IF EXISTS (SELECT FROM ingest_batches)
     OR EXISTS (SELECT FROM health_daily_metrics)
     OR EXISTS (SELECT FROM health_daily_rollups)
     OR EXISTS (SELECT FROM workouts)
     OR (SELECT count(*) FROM health_sync_status) <> 1
     OR EXISTS (SELECT FROM health_sync_status WHERE NOT singleton OR
              num_nonnulls(last_received_at,last_processed_at,last_error_at,last_error) <> 0) THEN
    RAISE EXCEPTION 'Existing health records require an explicit, verified profile assignment';
  END IF;
END;
$guard$;

ALTER TABLE ingest_batches RENAME COLUMN processed_at TO legacy_processed_at;
ALTER TABLE ingest_batches RENAME COLUMN payload_sha256 TO payload_hash;
ALTER TABLE ingest_batches ALTER COLUMN payload_hash TYPE text;
ALTER TABLE ingest_batches RENAME CONSTRAINT ingest_batches_automation_id_payload_sha256_key TO ingest_batches_payload_hash_key;

ALTER TABLE health_daily_metrics RENAME COLUMN source TO legacy_source;
ALTER TABLE health_daily_metrics RENAME COLUMN metric_name TO metric;
ALTER TABLE health_daily_metrics ADD COLUMN value numeric NOT NULL;

ALTER TABLE health_daily_rollups RENAME COLUMN active_energy_kcal TO active_energy;
ALTER TABLE health_daily_rollups ALTER COLUMN steps TYPE numeric, ALTER COLUMN active_energy TYPE numeric;

ALTER TABLE workouts RENAME COLUMN source_workout_id TO external_id;
ALTER TABLE workouts RENAME COLUMN name TO sport;
ALTER TABLE workouts RENAME COLUMN start_at TO starts_at;
ALTER TABLE workouts RENAME COLUMN end_at TO ends_at;
ALTER TABLE workouts ALTER COLUMN ends_at SET NOT NULL, ALTER COLUMN raw SET DEFAULT '{}'::jsonb;

ALTER TABLE health_sync_status RENAME COLUMN last_processed_at TO last_success_at;
ALTER TABLE health_sync_status ADD COLUMN data_through date;
