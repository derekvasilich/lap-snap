CREATE TYPE "public"."discipline" AS ENUM('cx', 'xc_mtb', 'xcc_mtb', 'enduro', 'dh', 'crit', 'road', 'gravel', 'track', 'other');--> statement-breakpoint
CREATE TYPE "public"."gallery_state" AS ENUM('draft', 'uploading', 'processing', 'review', 'published', 'archived');--> statement-breakpoint
CREATE TYPE "public"."ledger_entry_type" AS ENUM('sale_credit', 'refund_debit', 'payout_debit', 'adjustment');--> statement-breakpoint
CREATE TYPE "public"."optout_scope" AS ENUM('hide_photos', 'block_tagging');--> statement-breakpoint
CREATE TYPE "public"."order_item_kind" AS ENUM('photo', 'whole_race_bundle', 'one_per_lap_bundle');--> statement-breakpoint
CREATE TYPE "public"."order_status" AS ENUM('pending', 'paid', 'partially_refunded', 'refunded', 'failed');--> statement-breakpoint
CREATE TYPE "public"."participant_status" AS ENUM('finished', 'dnf', 'dns', 'dsq', 'pulled', 'lapped', 'unknown');--> statement-breakpoint
CREATE TYPE "public"."payment_provider" AS ENUM('stripe', 'paypal');--> statement-breakpoint
CREATE TYPE "public"."payout_schedule" AS ENUM('weekly', 'monthly', 'threshold');--> statement-breakpoint
CREATE TYPE "public"."payout_status" AS ENUM('pending', 'in_transit', 'paid', 'failed');--> statement-breakpoint
CREATE TYPE "public"."photo_status" AS ENUM('uploaded', 'processing', 'ready', 'hidden', 'deleted');--> statement-breakpoint
CREATE TYPE "public"."race_format" AS ENUM('laps', 'stages', 'runs', 'point_to_point');--> statement-breakpoint
CREATE TYPE "public"."race_moment_type" AS ENUM('holeshot', 'lead_change', 'winning_move', 'bell_lap', 'finish', 'prime', 'podium');--> statement-breakpoint
CREATE TYPE "public"."race_status" AS ENUM('upcoming', 'live', 'provisional', 'final');--> statement-breakpoint
CREATE TYPE "public"."source_platform" AS ENUM('zone4', 'racetiming', 'crossmgr', 'webscorer', 'race_roster', 'ccn', 'csv', 'custom');--> statement-breakpoint
CREATE TYPE "public"."tag_source" AS ENUM('ocr', 'reid', 'burst', 'timing', 'manual', 'racer_confirmed');--> statement-breakpoint
CREATE TYPE "public"."tag_state" AS ENUM('auto', 'possible', 'confirmed', 'rejected');--> statement-breakpoint
CREATE TYPE "public"."takedown_status" AS ENUM('open', 'actioned', 'rejected');--> statement-breakpoint
CREATE TYPE "public"."tax_type" AS ENUM('gst', 'hst', 'pst', 'qst', 'rst', 'sales');--> statement-breakpoint
CREATE TYPE "public"."timing_point_type" AS ENUM('lap_line', 'stage_start', 'stage_finish', 'checkpoint', 'finish');--> statement-breakpoint
CREATE TYPE "public"."user_role" AS ENUM('photographer', 'racer', 'organizer', 'admin');--> statement-breakpoint
CREATE TABLE "photographer_payout_settings" (
	"photographer_id" uuid PRIMARY KEY NOT NULL,
	"schedule" "payout_schedule" DEFAULT 'weekly' NOT NULL,
	"minimum_cents" integer DEFAULT 2500 NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "photographer_profiles" (
	"user_id" uuid PRIMARY KEY NOT NULL,
	"slug" "citext" NOT NULL,
	"display_name" text NOT NULL,
	"bio" text,
	"avatar_key" text,
	"cover_key" text,
	"home_region" text,
	"disciplines" "discipline"[] DEFAULT '{}' NOT NULL,
	"instagram_url" text,
	"website_url" text,
	"default_single_price_cents" integer,
	"default_bundle_price_cents" integer,
	"currency" char(3) DEFAULT 'CAD' NOT NULL,
	"default_watermark" jsonb,
	"stripe_account_id" text,
	"stripe_onboarded" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "photographer_profiles_slug_unique" UNIQUE("slug"),
	CONSTRAINT "photographer_profiles_stripe_account_id_unique" UNIQUE("stripe_account_id")
);
--> statement-breakpoint
CREATE TABLE "user_roles" (
	"user_id" uuid NOT NULL,
	"role" "user_role" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "user_roles_user_id_role_pk" PRIMARY KEY("user_id","role")
);
--> statement-breakpoint
CREATE TABLE "users" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"cognito_sub" text NOT NULL,
	"email" "citext" NOT NULL,
	"display_name" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "users_cognito_sub_unique" UNIQUE("cognito_sub"),
	CONSTRAINT "users_email_unique" UNIQUE("email")
);
--> statement-breakpoint
CREATE TABLE "events" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"slug" "citext" NOT NULL,
	"name" text NOT NULL,
	"starts_on" date NOT NULL,
	"ends_on" date,
	"location_name" text,
	"region" text,
	"country" char(2) DEFAULT 'CA' NOT NULL,
	"latitude" double precision,
	"longitude" double precision,
	"discipline" "discipline" NOT NULL,
	"series" text,
	"source_platform" "source_platform" NOT NULL,
	"external_event_id" text,
	"source_url" text,
	"media_accreditation_required" boolean DEFAULT false NOT NULL,
	"media_accreditation_url" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "events_slug_unique" UNIQUE("slug"),
	CONSTRAINT "events_source_external_uq" UNIQUE("source_platform","external_event_id")
);
--> statement-breakpoint
CREATE TABLE "passings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"participant_id" uuid NOT NULL,
	"timing_point_id" uuid NOT NULL,
	"lap_number" integer NOT NULL,
	"passing_at" timestamp (3) with time zone NOT NULL,
	"elapsed_ms" integer,
	"lap_time_ms" integer,
	"position_at_passing" integer,
	"gap_to_leader_ms" integer,
	"gap_to_ahead_ms" integer,
	"group_number" integer,
	CONSTRAINT "passings_participant_point_lap_uq" UNIQUE("participant_id","timing_point_id","lap_number")
);
--> statement-breakpoint
CREATE TABLE "race_moments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"race_id" uuid NOT NULL,
	"type" "race_moment_type" NOT NULL,
	"lap_number" integer,
	"participant_id" uuid,
	"starts_at" timestamp (3) with time zone NOT NULL,
	"ends_at" timestamp (3) with time zone NOT NULL
);
--> statement-breakpoint
CREATE TABLE "race_participants" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"race_id" uuid NOT NULL,
	"bib" text NOT NULL,
	"first_name" text,
	"last_name" text,
	"full_name" text NOT NULL,
	"team" text,
	"category" text,
	"license_id" text,
	"status" "participant_status" DEFAULT 'unknown' NOT NULL,
	"final_place" integer,
	"total_time_ms" integer,
	"laps_completed" integer,
	"gap_to_winner_ms" integer,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "race_participants_race_bib_uq" UNIQUE("race_id","bib")
);
--> statement-breakpoint
CREATE TABLE "races" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_id" uuid NOT NULL,
	"slug" "citext" NOT NULL,
	"name" text NOT NULL,
	"discipline" "discipline",
	"format" "race_format" DEFAULT 'laps' NOT NULL,
	"scheduled_start_at" timestamp with time zone,
	"actual_start_at" timestamp with time zone,
	"expected_laps" integer,
	"status" "race_status" DEFAULT 'upcoming' NOT NULL,
	"external_race_id" text,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "races_event_slug_uq" UNIQUE("event_id","slug")
);
--> statement-breakpoint
CREATE TABLE "results_revisions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_id" uuid NOT NULL,
	"source_platform" "source_platform" NOT NULL,
	"source_url" text,
	"raw_payload_key" text NOT NULL,
	"content_hash" text NOT NULL,
	"is_final" boolean DEFAULT false NOT NULL,
	"fetched_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "results_revisions_event_hash_uq" UNIQUE("event_id","content_hash")
);
--> statement-breakpoint
CREATE TABLE "timing_points" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"race_id" uuid NOT NULL,
	"name" text NOT NULL,
	"type" "timing_point_type" DEFAULT 'lap_line' NOT NULL,
	"sequence" integer DEFAULT 0 NOT NULL,
	"course_position" real,
	CONSTRAINT "timing_points_race_name_uq" UNIQUE("race_id","name")
);
--> statement-breakpoint
CREATE TABLE "camera_clock_offsets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"gallery_id" uuid NOT NULL,
	"camera_serial" text NOT NULL,
	"valid_from" timestamp with time zone,
	"valid_to" timestamp with time zone,
	"offset_ms" bigint NOT NULL,
	"residual_ms" integer,
	"n_matches" integer DEFAULT 0 NOT NULL,
	"manual_override" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "detected_riders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"photo_id" uuid NOT NULL,
	"bbox" jsonb NOT NULL,
	"number_regions" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"ocr_candidates" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"embedding" vector(512),
	"cluster_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "galleries" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"photographer_id" uuid NOT NULL,
	"event_id" uuid NOT NULL,
	"title" text,
	"state" "gallery_state" DEFAULT 'draft' NOT NULL,
	"single_price_cents" integer NOT NULL,
	"whole_race_bundle_price_cents" integer,
	"one_per_lap_bundle_price_cents" integer,
	"currency" char(3) DEFAULT 'CAD' NOT NULL,
	"watermark" jsonb,
	"hub_visibility" boolean DEFAULT true NOT NULL,
	"cross_photographer_bundles" boolean DEFAULT false NOT NULL,
	"accreditation_confirmed" boolean DEFAULT false NOT NULL,
	"published_at" timestamp with time zone,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "galleries_photographer_event_uq" UNIQUE("photographer_id","event_id")
);
--> statement-breakpoint
CREATE TABLE "photo_spots" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"gallery_id" uuid NOT NULL,
	"name" text,
	"latitude" double precision,
	"longitude" double precision,
	"course_position" real,
	"starts_at" timestamp with time zone,
	"ends_at" timestamp with time zone,
	"spot_lag_fraction" real,
	"auto_detected" boolean DEFAULT false NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "photo_tags" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"photo_id" uuid NOT NULL,
	"detected_rider_id" uuid,
	"participant_id" uuid NOT NULL,
	"source" "tag_source" NOT NULL,
	"confidence" real NOT NULL,
	"state" "tag_state" NOT NULL,
	"race_id" uuid,
	"lap_number" integer,
	"position_at_capture" integer,
	"gap_to_leader_ms" integer,
	"group_number" integer,
	"race_moment_id" uuid,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "photo_tags_photo_participant_uq" UNIQUE("photo_id","participant_id")
);
--> statement-breakpoint
CREATE TABLE "photos" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"gallery_id" uuid NOT NULL,
	"original_key" text NOT NULL,
	"preview_key" text,
	"thumb_key" text,
	"original_filename" text,
	"sha256" text NOT NULL,
	"width" integer,
	"height" integer,
	"bytes" bigint,
	"captured_at_raw" timestamp (3),
	"captured_at_offset" text,
	"captured_at_corrected" timestamp (3) with time zone,
	"camera_serial" text,
	"camera_model" text,
	"latitude" double precision,
	"longitude" double precision,
	"photo_spot_id" uuid,
	"burst_id" uuid,
	"status" "photo_status" DEFAULT 'uploaded' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "photos_gallery_sha_uq" UNIQUE("gallery_id","sha256")
);
--> statement-breakpoint
CREATE TABLE "training_labels" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"photo_id" uuid NOT NULL,
	"detected_rider_id" uuid,
	"bib" text NOT NULL,
	"label_source" "tag_source" NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "fee_schedules" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"version" integer NOT NULL,
	"region" text DEFAULT 'default' NOT NULL,
	"pct_bps" integer NOT NULL,
	"fixed_cents" integer NOT NULL,
	"min_fee_cents" integer DEFAULT 0 NOT NULL,
	"currency" char(3) DEFAULT 'CAD' NOT NULL,
	"effective_from" date NOT NULL,
	"effective_to" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fee_schedules_region_version_uq" UNIQUE("region","version")
);
--> statement-breakpoint
CREATE TABLE "order_item_photos" (
	"order_item_id" uuid NOT NULL,
	"photo_id" uuid NOT NULL,
	CONSTRAINT "order_item_photos_order_item_id_photo_id_pk" PRIMARY KEY("order_item_id","photo_id")
);
--> statement-breakpoint
CREATE TABLE "order_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"order_id" uuid NOT NULL,
	"kind" "order_item_kind" NOT NULL,
	"photographer_id" uuid NOT NULL,
	"gallery_id" uuid NOT NULL,
	"photo_id" uuid,
	"participant_id" uuid,
	"list_price_cents" integer NOT NULL,
	"photographer_credit_cents" integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE "orders" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"buyer_email" "citext" NOT NULL,
	"buyer_user_id" uuid,
	"status" "order_status" DEFAULT 'pending' NOT NULL,
	"payment_provider" "payment_provider" NOT NULL,
	"provider_payment_id" text,
	"currency" char(3) NOT NULL,
	"subtotal_cents" integer NOT NULL,
	"service_fee_cents" integer NOT NULL,
	"tax_cents" integer NOT NULL,
	"total_cents" integer NOT NULL,
	"tax_breakdown" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"buyer_country" char(2),
	"buyer_region" text,
	"fee_schedule_id" uuid NOT NULL,
	"source_photographer_id" uuid,
	"shared_email_with" uuid[] DEFAULT '{}' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"paid_at" timestamp with time zone,
	CONSTRAINT "orders_provider_payment_id_unique" UNIQUE("provider_payment_id")
);
--> statement-breakpoint
CREATE TABLE "payouts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"photographer_id" uuid NOT NULL,
	"amount_cents" integer NOT NULL,
	"currency" char(3) NOT NULL,
	"status" "payout_status" DEFAULT 'pending' NOT NULL,
	"stripe_transfer_id" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"paid_at" timestamp with time zone,
	CONSTRAINT "payouts_stripe_transfer_id_unique" UNIQUE("stripe_transfer_id")
);
--> statement-breakpoint
CREATE TABLE "photographer_balance_ledger" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"photographer_id" uuid NOT NULL,
	"entry_type" "ledger_entry_type" NOT NULL,
	"amount_cents" integer NOT NULL,
	"currency" char(3) NOT NULL,
	"order_id" uuid,
	"order_item_id" uuid,
	"payout_id" uuid,
	"memo" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ledger_order_item_entry_uq" UNIQUE("order_item_id","entry_type")
);
--> statement-breakpoint
CREATE TABLE "tax_rates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"country" char(2) NOT NULL,
	"region" text NOT NULL,
	"type" "tax_type" NOT NULL,
	"rate_ppm" integer NOT NULL,
	"verified" boolean DEFAULT false NOT NULL,
	"effective_from" date NOT NULL,
	"effective_to" date,
	CONSTRAINT "tax_rates_region_type_from_uq" UNIQUE("country","region","type","effective_from")
);
--> statement-breakpoint
CREATE TABLE "photo_notification_subscriptions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"event_id" uuid NOT NULL,
	"race_id" uuid,
	"bib" text,
	"rider_name" text,
	"email" "citext" NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"notified_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "rider_optouts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"participant_id" uuid,
	"license_id" text,
	"full_name" text NOT NULL,
	"email" "citext" NOT NULL,
	"scope" "optout_scope" DEFAULT 'hide_photos' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"verified_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "takedown_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"photo_id" uuid NOT NULL,
	"requester_email" "citext" NOT NULL,
	"reason" text NOT NULL,
	"status" "takedown_status" DEFAULT 'open' NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone,
	"resolved_by" uuid
);
--> statement-breakpoint
ALTER TABLE "photographer_payout_settings" ADD CONSTRAINT "photographer_payout_settings_photographer_id_users_id_fk" FOREIGN KEY ("photographer_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "photographer_profiles" ADD CONSTRAINT "photographer_profiles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "user_roles" ADD CONSTRAINT "user_roles_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "events" ADD CONSTRAINT "events_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "passings" ADD CONSTRAINT "passings_participant_id_race_participants_id_fk" FOREIGN KEY ("participant_id") REFERENCES "public"."race_participants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "passings" ADD CONSTRAINT "passings_timing_point_id_timing_points_id_fk" FOREIGN KEY ("timing_point_id") REFERENCES "public"."timing_points"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "race_moments" ADD CONSTRAINT "race_moments_race_id_races_id_fk" FOREIGN KEY ("race_id") REFERENCES "public"."races"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "race_moments" ADD CONSTRAINT "race_moments_participant_id_race_participants_id_fk" FOREIGN KEY ("participant_id") REFERENCES "public"."race_participants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "race_participants" ADD CONSTRAINT "race_participants_race_id_races_id_fk" FOREIGN KEY ("race_id") REFERENCES "public"."races"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "races" ADD CONSTRAINT "races_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "results_revisions" ADD CONSTRAINT "results_revisions_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "timing_points" ADD CONSTRAINT "timing_points_race_id_races_id_fk" FOREIGN KEY ("race_id") REFERENCES "public"."races"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "camera_clock_offsets" ADD CONSTRAINT "camera_clock_offsets_gallery_id_galleries_id_fk" FOREIGN KEY ("gallery_id") REFERENCES "public"."galleries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "detected_riders" ADD CONSTRAINT "detected_riders_photo_id_photos_id_fk" FOREIGN KEY ("photo_id") REFERENCES "public"."photos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "galleries" ADD CONSTRAINT "galleries_photographer_id_users_id_fk" FOREIGN KEY ("photographer_id") REFERENCES "public"."users"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "galleries" ADD CONSTRAINT "galleries_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "photo_spots" ADD CONSTRAINT "photo_spots_gallery_id_galleries_id_fk" FOREIGN KEY ("gallery_id") REFERENCES "public"."galleries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "photo_tags" ADD CONSTRAINT "photo_tags_photo_id_photos_id_fk" FOREIGN KEY ("photo_id") REFERENCES "public"."photos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "photo_tags" ADD CONSTRAINT "photo_tags_detected_rider_id_detected_riders_id_fk" FOREIGN KEY ("detected_rider_id") REFERENCES "public"."detected_riders"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "photo_tags" ADD CONSTRAINT "photo_tags_participant_id_race_participants_id_fk" FOREIGN KEY ("participant_id") REFERENCES "public"."race_participants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "photo_tags" ADD CONSTRAINT "photo_tags_race_id_races_id_fk" FOREIGN KEY ("race_id") REFERENCES "public"."races"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "photo_tags" ADD CONSTRAINT "photo_tags_race_moment_id_race_moments_id_fk" FOREIGN KEY ("race_moment_id") REFERENCES "public"."race_moments"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "photo_tags" ADD CONSTRAINT "photo_tags_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "photos" ADD CONSTRAINT "photos_gallery_id_galleries_id_fk" FOREIGN KEY ("gallery_id") REFERENCES "public"."galleries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "photos" ADD CONSTRAINT "photos_photo_spot_id_photo_spots_id_fk" FOREIGN KEY ("photo_spot_id") REFERENCES "public"."photo_spots"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "training_labels" ADD CONSTRAINT "training_labels_photo_id_photos_id_fk" FOREIGN KEY ("photo_id") REFERENCES "public"."photos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "training_labels" ADD CONSTRAINT "training_labels_detected_rider_id_detected_riders_id_fk" FOREIGN KEY ("detected_rider_id") REFERENCES "public"."detected_riders"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "training_labels" ADD CONSTRAINT "training_labels_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_item_photos" ADD CONSTRAINT "order_item_photos_order_item_id_order_items_id_fk" FOREIGN KEY ("order_item_id") REFERENCES "public"."order_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_item_photos" ADD CONSTRAINT "order_item_photos_photo_id_photos_id_fk" FOREIGN KEY ("photo_id") REFERENCES "public"."photos"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_photographer_id_users_id_fk" FOREIGN KEY ("photographer_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_gallery_id_galleries_id_fk" FOREIGN KEY ("gallery_id") REFERENCES "public"."galleries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_photo_id_photos_id_fk" FOREIGN KEY ("photo_id") REFERENCES "public"."photos"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "order_items" ADD CONSTRAINT "order_items_participant_id_race_participants_id_fk" FOREIGN KEY ("participant_id") REFERENCES "public"."race_participants"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_buyer_user_id_users_id_fk" FOREIGN KEY ("buyer_user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_fee_schedule_id_fee_schedules_id_fk" FOREIGN KEY ("fee_schedule_id") REFERENCES "public"."fee_schedules"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "orders" ADD CONSTRAINT "orders_source_photographer_id_users_id_fk" FOREIGN KEY ("source_photographer_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payouts" ADD CONSTRAINT "payouts_photographer_id_users_id_fk" FOREIGN KEY ("photographer_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "photographer_balance_ledger" ADD CONSTRAINT "photographer_balance_ledger_photographer_id_users_id_fk" FOREIGN KEY ("photographer_id") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "photographer_balance_ledger" ADD CONSTRAINT "photographer_balance_ledger_order_id_orders_id_fk" FOREIGN KEY ("order_id") REFERENCES "public"."orders"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "photographer_balance_ledger" ADD CONSTRAINT "photographer_balance_ledger_order_item_id_order_items_id_fk" FOREIGN KEY ("order_item_id") REFERENCES "public"."order_items"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "photographer_balance_ledger" ADD CONSTRAINT "photographer_balance_ledger_payout_id_payouts_id_fk" FOREIGN KEY ("payout_id") REFERENCES "public"."payouts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "photo_notification_subscriptions" ADD CONSTRAINT "photo_notification_subscriptions_event_id_events_id_fk" FOREIGN KEY ("event_id") REFERENCES "public"."events"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "photo_notification_subscriptions" ADD CONSTRAINT "photo_notification_subscriptions_race_id_races_id_fk" FOREIGN KEY ("race_id") REFERENCES "public"."races"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rider_optouts" ADD CONSTRAINT "rider_optouts_participant_id_race_participants_id_fk" FOREIGN KEY ("participant_id") REFERENCES "public"."race_participants"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "takedown_requests" ADD CONSTRAINT "takedown_requests_photo_id_photos_id_fk" FOREIGN KEY ("photo_id") REFERENCES "public"."photos"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "takedown_requests" ADD CONSTRAINT "takedown_requests_resolved_by_users_id_fk" FOREIGN KEY ("resolved_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "events_name_trgm_idx" ON "events" USING gin ("name" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "events_location_trgm_idx" ON "events" USING gin ("location_name" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "events_starts_on_idx" ON "events" USING btree ("starts_on");--> statement-breakpoint
CREATE INDEX "passings_point_lap_time_idx" ON "passings" USING btree ("timing_point_id","lap_number","passing_at");--> statement-breakpoint
CREATE INDEX "race_moments_race_idx" ON "race_moments" USING btree ("race_id");--> statement-breakpoint
CREATE INDEX "race_participants_name_trgm_idx" ON "race_participants" USING gin ("full_name" gin_trgm_ops);--> statement-breakpoint
CREATE INDEX "race_participants_bib_idx" ON "race_participants" USING btree ("bib");--> statement-breakpoint
CREATE INDEX "race_participants_license_idx" ON "race_participants" USING btree ("license_id");--> statement-breakpoint
CREATE INDEX "camera_clock_offsets_gallery_camera_idx" ON "camera_clock_offsets" USING btree ("gallery_id","camera_serial");--> statement-breakpoint
CREATE INDEX "detected_riders_photo_idx" ON "detected_riders" USING btree ("photo_id");--> statement-breakpoint
CREATE INDEX "detected_riders_embedding_hnsw_idx" ON "detected_riders" USING hnsw ("embedding" vector_cosine_ops);--> statement-breakpoint
CREATE INDEX "photo_tags_participant_state_idx" ON "photo_tags" USING btree ("participant_id","state");--> statement-breakpoint
CREATE INDEX "photo_tags_race_lap_idx" ON "photo_tags" USING btree ("race_id","lap_number");--> statement-breakpoint
CREATE INDEX "photos_gallery_captured_idx" ON "photos" USING btree ("gallery_id","captured_at_corrected");--> statement-breakpoint
CREATE INDEX "order_items_order_idx" ON "order_items" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "orders_buyer_email_idx" ON "orders" USING btree ("buyer_email");--> statement-breakpoint
CREATE INDEX "ledger_photographer_idx" ON "photographer_balance_ledger" USING btree ("photographer_id","created_at");--> statement-breakpoint
CREATE INDEX "photo_notification_subscriptions_event_idx" ON "photo_notification_subscriptions" USING btree ("event_id");--> statement-breakpoint
CREATE INDEX "rider_optouts_license_idx" ON "rider_optouts" USING btree ("license_id");