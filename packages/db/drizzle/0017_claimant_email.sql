ALTER TABLE "photo_tags" ADD COLUMN "claimant_email" text;--> statement-breakpoint
UPDATE "photo_tags" t SET "claimant_email" = lower(u."email") FROM "users" u WHERE t."source" = 'racer_confirmed' AND t."created_by" = u."id";
