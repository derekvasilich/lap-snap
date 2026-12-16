CREATE TYPE "public"."race_start_source" AS ENUM('recorded', 'scheduled', 'manual', 'solved', 'unknown');--> statement-breakpoint
ALTER TYPE "public"."source_platform" ADD VALUE 'raceresult' BEFORE 'racetiming';--> statement-breakpoint
ALTER TABLE "passings" ALTER COLUMN "passing_at" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "race_moments" ALTER COLUMN "starts_at" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "race_moments" ALTER COLUMN "ends_at" DROP NOT NULL;--> statement-breakpoint
ALTER TABLE "races" ALTER COLUMN "actual_start_at" SET DATA TYPE timestamp (3) with time zone;--> statement-breakpoint
ALTER TABLE "races" ADD COLUMN "start_source" "race_start_source" DEFAULT 'unknown' NOT NULL;--> statement-breakpoint
ALTER TABLE "races" ADD COLUMN "wave" text;