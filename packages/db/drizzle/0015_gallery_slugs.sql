ALTER TABLE "galleries" DROP CONSTRAINT "galleries_photographer_event_uq";--> statement-breakpoint
ALTER TABLE "galleries" ADD COLUMN "slug" text;--> statement-breakpoint
-- Existing galleries were one per photographer per event, at /p/<photographer>/<event slug>:
-- giving each its event's slug keeps every link already shared working.
UPDATE "galleries" SET "slug" = e."slug" FROM "events" e WHERE e."id" = "galleries"."event_id";--> statement-breakpoint
ALTER TABLE "galleries" ALTER COLUMN "slug" SET NOT NULL;--> statement-breakpoint
CREATE INDEX "galleries_photographer_event_idx" ON "galleries" USING btree ("photographer_id","event_id");--> statement-breakpoint
ALTER TABLE "galleries" ADD CONSTRAINT "galleries_photographer_slug_uq" UNIQUE("photographer_id","slug");
