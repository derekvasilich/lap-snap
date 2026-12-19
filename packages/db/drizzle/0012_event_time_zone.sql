ALTER TABLE "events" ADD COLUMN "time_zone" text;--> statement-breakpoint
CREATE INDEX "events_country_region_idx" ON "events" USING btree ("country","region");