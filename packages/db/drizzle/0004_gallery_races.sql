CREATE TABLE "gallery_races" (
	"gallery_id" uuid NOT NULL,
	"race_id" uuid NOT NULL,
	CONSTRAINT "gallery_races_gallery_id_race_id_pk" PRIMARY KEY("gallery_id","race_id")
);
--> statement-breakpoint
ALTER TABLE "gallery_races" ADD CONSTRAINT "gallery_races_gallery_id_galleries_id_fk" FOREIGN KEY ("gallery_id") REFERENCES "public"."galleries"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "gallery_races" ADD CONSTRAINT "gallery_races_race_id_races_id_fk" FOREIGN KEY ("race_id") REFERENCES "public"."races"("id") ON DELETE cascade ON UPDATE no action;