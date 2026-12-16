-- The photographer balance ledger is append-only: corrections are new 'adjustment' rows.
CREATE OR REPLACE FUNCTION forbid_ledger_mutation() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'photographer_balance_ledger is append-only (% not allowed)', TG_OP;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER photographer_balance_ledger_append_only
  BEFORE UPDATE OR DELETE ON photographer_balance_ledger
  FOR EACH ROW EXECUTE FUNCTION forbid_ledger_mutation();
