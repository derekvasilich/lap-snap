ALTER TABLE "photos" ADD COLUMN "plates_read_at" timestamp with time zone;--> statement-breakpoint
-- Photos already read by the tagger (they have riders or plate reads) aren't read again.
UPDATE "photos" SET "plates_read_at" = "updated_at"
WHERE EXISTS (SELECT 1 FROM "detected_riders" d WHERE d."photo_id" = "photos"."id")
   OR EXISTS (SELECT 1 FROM "photo_tags" t WHERE t."photo_id" = "photos"."id" AND t."source" = 'ocr');
