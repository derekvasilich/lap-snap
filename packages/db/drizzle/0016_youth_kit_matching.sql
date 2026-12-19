ALTER TABLE "races" ADD COLUMN "youth" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "galleries" ADD COLUMN "kit_matching" boolean DEFAULT true NOT NULL;--> statement-breakpoint
-- Mark races already imported (new imports use core isYouthRace; this is the same rule).
UPDATE "races" SET "youth" = true
WHERE "name" ~* '\m(youth|juniors?|jrs?|kids?|boys|girls|cadet(te)?s?|minimes?|benjamins?|juv[eé]niles?|high school|nica)\M'
   OR ((regexp_match("name", '\m(?:u\s?-?|under\s+|moins de\s+)(\d{1,2})\M', 'i'))[1])::int <= 19
   OR (
     ((regexp_match("name", '\m(\d{1,2})\s?[-–]\s?(\d{1,2})\M'))[1])::int >= 5
     AND ((regexp_match("name", '\m(\d{1,2})\s?[-–]\s?(\d{1,2})\M'))[2])::int <= 18
     AND ((regexp_match("name", '\m(\d{1,2})\s?[-–]\s?(\d{1,2})\M'))[1])::int
         <= ((regexp_match("name", '\m(\d{1,2})\s?[-–]\s?(\d{1,2})\M'))[2])::int
   );
