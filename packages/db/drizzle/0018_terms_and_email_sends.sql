CREATE TABLE "email_sends" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"kind" text NOT NULL,
	"recipient" "citext" NOT NULL,
	"visitor" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "photographer_profiles" ADD COLUMN "terms_version" text;--> statement-breakpoint
ALTER TABLE "photographer_profiles" ADD COLUMN "terms_accepted_at" timestamp with time zone;--> statement-breakpoint
CREATE INDEX "email_sends_recipient_idx" ON "email_sends" USING btree ("recipient","created_at");--> statement-breakpoint
CREATE INDEX "email_sends_visitor_idx" ON "email_sends" USING btree ("visitor","created_at");