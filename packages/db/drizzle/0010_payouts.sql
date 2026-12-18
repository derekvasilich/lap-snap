ALTER TABLE "payouts" ADD COLUMN "failure_reason" text;--> statement-breakpoint
CREATE INDEX "payouts_photographer_idx" ON "payouts" USING btree ("photographer_id","created_at");--> statement-breakpoint
CREATE UNIQUE INDEX "payouts_one_pending_uq" ON "payouts" USING btree ("photographer_id","currency") WHERE "payouts"."status" = 'pending';--> statement-breakpoint
ALTER TABLE "photographer_balance_ledger" ADD CONSTRAINT "ledger_payout_entry_uq" UNIQUE("payout_id","entry_type");