-- Kit fingerprints are Youtu ReID (768 numbers). Nothing wrote the old 512-number column, but
-- clear it anyway so the type change can't fail; re-tagging a photo refills it.
UPDATE "detected_riders" SET "embedding" = NULL;--> statement-breakpoint
ALTER TABLE "detected_riders" ALTER COLUMN "embedding" SET DATA TYPE vector(768);
