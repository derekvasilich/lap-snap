ALTER TYPE "public"."order_item_kind" ADD VALUE 'package';--> statement-breakpoint
ALTER TABLE "orders" ADD COLUMN "download_token" text NOT NULL;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_download_token_unique" UNIQUE("download_token");