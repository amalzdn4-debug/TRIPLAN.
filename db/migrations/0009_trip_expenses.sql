-- 0009: real costs a traveller enters for a trip (the budget tracker). Only what the user types:
-- no prices are fetched or estimated. Amounts are in the trip's currency (no conversion).
-- Adds a new table only; no existing data is changed.
CREATE TABLE IF NOT EXISTS trip_expenses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  trip_id uuid NOT NULL REFERENCES trips(id) ON DELETE CASCADE,
  amount numeric(12, 2) NOT NULL CHECK (amount > 0),
  category text NOT NULL CHECK (category IN ('accommodation', 'food', 'activities', 'transport', 'shopping', 'other')),
  day_index integer CHECK (day_index IS NULL OR day_index >= 0),
  note text NOT NULL DEFAULT '',
  paid_by uuid REFERENCES trip_participants(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS trip_expenses_trip_idx ON trip_expenses (trip_id, created_at);
