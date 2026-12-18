# Project Overview
Build **LapSnap**, a racing photography platform for competitive cycling: **Cyclocross (CX), Mountain Bike (XC, Enduro, DH), Criteriums (Crits), Road, and Gravel**. Track / Velodrome is deferred (different lighting, numbering, and rarely-published splits).

**Core principle: every photo is a moment in a rider's race.** LapSnap doesn't just tag *who* is in a photo — it ties each photo to the official results: **which race, which lap/stage, what position the rider held at that moment, the gap to the leader, who they were racing with, and where on the course it was taken.** Results are the primary way racers navigate photos, and photos make the results come alive.

**Value proposition:**
- **Photographers** sign up free, get a public portfolio (`/p/[slug]`), upload event photos (including live from the camera on race day), and our pipeline matches the event, pulls official start lists / results / lap splits, and tags every rider using a hybrid of number detection + OCR, visual re-identification (kit/helmet/bike — never faces), and timing correlation against lap splits.
- **Racers** open the results, click their name, and see their **Race Story**: every lap, their position and lap time, and the photos from each lap. They buy high-res unwatermarked downloads with a buyer service fee added at checkout.
- **Organizers** sync start lists and timing data, accredit official photographers, embed galleries on their race site, and earn a revenue share.

---

# Results ↔ Photos: The Core Data Model

Everything else in this document builds on this section.

## Timing abstraction (works across disciplines)
Different disciplines time differently, so we generalize "laps" into **timing segments**:

| Discipline | Format | Segments | Typical timing data |
|---|---|---|---|
| CX | Laps | Lap 1..N (riders may be lapped or pulled under the 80% rule) | Lap splits (chip/manual), final results |
| XC MTB | Laps | Start loop + Lap 1..N | Lap splits, final results |
| Crit | Laps | Lap 1..N, primes, bell lap | Transponder passings (e.g. MyLaps/Orbits exports), finish order |
| Enduro | Stages | Stage 1..N timed runs; transitions untimed | Stage start/finish times per rider |
| DH | Runs | Seeding run, Final run | Run start/finish times |
| Road / Gravel | Point-to-point | Start → checkpoints / KOM / sprints → finish | Start time, checkpoint & finish times |

- **Lap number is per-rider, not per-race.** A lapped rider's "lap 5" happens at a different time than the leader's lap 5. Every computation keys on the rider's own passing history.
- **Derived per-passing metrics** (computed by the results worker after each ingestion): elapsed time, lap time, **position at passing**, **gap to leader**, **gap to rider ahead/behind**, and **group membership** (riders within ~1s at the line = same group; detect the break vs. the chase vs. the pack).

## From photo timestamp to race moment
1. **Clock correction.** Camera clocks drift, are set to the wrong timezone, and EXIF rarely includes an offset. For each `(gallery, camera_body_serial)` we solve a **clock offset** by robust regression (RANSAC / Huber) of high-confidence bib reads against official passing times.
2. **Photo spot lag.** The photographer isn't at the timing line. A rider passes the photographer at `passing_time + spot_lag`, where `spot_lag` ≈ a fraction of that rider's lap time. Solve `spot_lag` as a fraction of lap time (so it holds for fast and slow riders alike) jointly with the clock offset.
3. **Photographers move.** Segment each camera's timeline wherever the residuals jump (change-point detection). Each segment is a **photo spot** with its own lag. Photographers can name spots ("Barriers", "Sand pit", "Run-up", "Turn 3") or drop a pin on a course map; GPS EXIF is used when present.
4. **Race moment resolution.** With corrected time + spot lag, for every tagged rider we compute: `race_id`, `lap_number` (or stage/checkpoint), `position_at_capture` (interpolated between that rider's passings), `gap_to_leader`, `group` (break/chase/pack), and the other riders in the same group.
5. **Timing as a tagging signal (feedback loop).** Once offsets are solved, the expected passing window for every rider at that spot narrows the candidate set for untagged/obscured riders. In a crit peloton, timing alone can reduce candidates from 80 riders to the 15 in that group.

## Auto-generated photo context
Every tagged photo carries machine-generated context, shown on the photo page and usable in captions and share cards:
> *"Lap 3 of 6 · 4th place · +12s to leader · chasing with #112 and #87 · Barriers · Elite Men · Photo: Jane Doe"*

Special moments are auto-labelled from results + timing: **Holeshot / Lap 1**, **Bell lap**, **Final lap**, **Finish line / sprint**, **Prime lap**, **Winning move** (the lap where the eventual winner took the lead), **Podium** (manual or detected).

## Results data quality
- Re-poll results during race day and until the organizer/platform marks them **final**. Results get revised (DQs, time corrections, category changes). On every revision, re-run race-moment resolution for affected photos.
- If lap splits aren't published, fall back to: (a) organizer upload of timing-system exports (Orbits/RaceResult/Webscorer CSV), (b) **inferred laps** from photo sightings — the leader passing the same photo spot repeatedly gives lap times, and rider order within each pass gives an approximate position.
- Store every raw source payload (S3) so we can re-parse when parsers improve.

---

# Tech Stack & Architecture

**Everything runs on AWS** (primary region `ca-central-1` for Canadian data residency; GPU jobs may run in another region if spot capacity requires it).

- **Language split: TypeScript everywhere except ML.** TypeScript owns the database schema, all business logic (fees, tax, payouts, results ingestion, race context), the web app, and infrastructure. **Python is limited to the photo-tagging GPU job and the timing solver**, which need the ML and numeric libraries (onnxruntime, OpenCV, numpy/scipy).
- **Repo:** monorepo using **npm workspaces**:
  ```
  apps/web            Next.js app
  packages/db         Drizzle schema, migrations, typed query helpers (single source of truth for the schema)
  packages/core       Shared business logic + Zod schemas: fees, tax, race-context maths, results normalization
  services/ingest     TypeScript Lambdas: event-directory-syncer, results-scraper, race-context, preview
  services/tagging    Python (managed with uv): photo-tagging-worker + timing-solver
  infra               AWS CDK (TypeScript)
  ```
- **Frontend & Web BFF (`apps/web`):**
  - Next.js (App Router), TypeScript, Tailwind CSS, shadcn/ui.
  - Server-rendered public pages (SEO + OpenGraph), S3 presigned multipart uploads, SQS enqueueing, Stripe webhooks.
  - **Database access:** Next.js server components / server actions / route handlers query Postgres directly through `packages/db` (Drizzle). Database types flow end-to-end into the UI.
  - **Hosting:** AWS Amplify Hosting (managed Next.js SSR) for the MVP; move to a container on ECS Fargate behind CloudFront if more control is needed.
  - **Auth: Amazon Cognito** (email/password + Google federation, Managed Login). Cognito stores identity only; roles and profiles live in Postgres (`users` keyed by Cognito `sub`). Verify tokens server-side with `aws-jwt-verify`.
  - **Images are served as pre-generated sizes from CloudFront** (thumb ~400px, preview ~1600px watermarked). Do not use Next.js on-the-fly image optimization for gallery photos.
- **Database schema & migrations (`packages/db`):** **Drizzle ORM + drizzle-kit migrations** are the single source of truth. Extensions and indexes Drizzle can't express (pg_trgm GIN, HNSW, citext) go in custom SQL migrations.
- **TypeScript Lambdas (`services/ingest`):** Node.js 24, bundled with esbuild via CDK `NodejsFunction`. Libraries: Zod (validation), native `fetch` + `p-retry` (HTTP with retry/backoff), `cheerio` (HTML parsing), `csv-parse` (CSV/timing exports), `sharp` (thumbnails + watermarks), `exifr` (EXIF). Functions: `event-directory-syncer`, `results-scraper`, `race-context`, `preview`.
- **Python services (`services/tagging`):** Python 3.12+, managed with `uv`, plain SQL via `psycopg` v3 with Pydantic row models (no ORM, no migrations).
  - **Database contract:** Python reads `galleries`, `gallery_races`, `photos`, `races`, `race_participants`, `passings`, and writes only `detected_riders`, `photo_tags`, `camera_clock_offsets`, `photo_spots`, and the tagging columns on `photos` (`captured_at_corrected`, `photo_spot_id`, `burst_id`). **CI check:** apply the Drizzle migrations to a throwaway Postgres and run the Python integration tests against it, so any schema change that breaks Python fails the build.
  - **`timing-solver`** (Python Lambda with numpy/scipy, also importable in-process by the tagging job): clock offsets, spot lags, and per-photo race-moment resolution.
  - **GPU batch tagging (`photo-tagging-worker`):** containerized, run as **one job per gallery batch on AWS Batch (or ECS) with GPU spot instances** (g4dn/g5), triggered from SQS. Lambda has no GPU and 10GB-image cold starts are too slow for 3,000-photo race-day dumps.
  - **All ML models exported to ONNX and run with `onnxruntime-gpu`.** This avoids torch/Paddle dependency conflicts and keeps the image small.
- **ML model licensing (commercial-safe only):**
  - Detection: **RT-DETR, D-FINE, RTMDet, or YOLOX** (Apache-2.0). **Do not use `ultralytics`/YOLOv8 (AGPL-3.0)** unless an Enterprise license is purchased.
  - OCR: PaddleOCR (Apache-2.0) recognition model, digits-only charset.
  - Re-ID: OSNet via `torchreid` (MIT) and/or DINOv2 (Apache-2.0).
- **Infrastructure as Code (`infra/`):** AWS CDK (TypeScript): S3 buckets (`raw-originals` private, `derivatives` for thumbs/previews, `source-payloads` for raw results data) with CORS + lifecycle rules; CloudFront (signed URLs for originals); SQS queues with DLQs; EventBridge cron; Lambdas; AWS Batch GPU compute environment + job queue.
- **Database:** **Aurora Serverless v2 PostgreSQL 17 with the RDS Data API.** Everything (Lambdas, Amplify-hosted pages, the migration Lambda) talks to it over HTTPS through the Data API, so nothing else runs in the VPC: no NAT Gateway, no RDS Proxy, no VPC endpoints, no connection pooling. The VPC only exists because Aurora needs one (isolated subnets, no internet path). Dev scales to zero and pauses after 10 idle minutes (the first query after a pause takes ~15 s and is retried automatically); prod keeps 0.5 ACU warm. *Why not RDS in a VPC:* Amplify Hosting SSR can't reach a private VPC database, and Lambdas inside a VPC can't reach timing sites without a NAT Gateway. *To verify at first deploy:* Drizzle's Data API driver against the real schema (tests run on node-postgres), and Data API availability in `ca-central-1`. Extensions:
  - `pg_trgm` (built into Postgres) for typo-tolerant fuzzy search: it compares text by 3-letter chunks, so "Kingstn Cyclocros" still finds "Kingston Cyclocross". Used for autocomplete on event names/locations and rider names.
  - `pgvector` with HNSW for kit/bike re-ID embeddings.
- **Payments:** Stripe Connect Express using **Separate Charges and Transfers**, with PayPal offered as a checkout payment method. See **Payments & Fees** below.
- **Reliability:** SQS is at-least-once, so every worker must be **idempotent** (upserts, dedupe keys). Each gallery has a processing state machine (`uploading → previewing → tagging → resolving_context → review → published`) surfaced in the dashboard.

---

# Payments & Fees

## Principle: "You set $10, you get $10."
Photographers keep **100% of their list price**. All processing costs and LapSnap's margin come from a **buyer service fee** shown transparently at checkout. This is the main photographer recruiting pitch, since most race-photo platforms take 20–50% of each sale.

## Processor choice
- **Stripe Connect Express with Separate Charges and Transfers.** One checkout charge can cover photos from several photographers, and the platform then transfers each photographer's share. The platform holds the balance for photographers who haven't connected Stripe yet (within Stripe's holding limits).
- **PayPal as a payment method at checkout** (via Stripe where supported, or PayPal Checkout alongside), because many racers prefer it. PayPal is *not* the marketplace payout system: its fees are equal or higher and its marketplace product needs partner approval.
- **Ruled out:**
  - Merchant-of-record services (Paddle, Lemon Squeezy, FastSpring): ~5% + 50¢, and they don't support third-party seller payouts.
  - Square and Helcim: no split payments between sellers.
- **Revisit at scale:** Adyen for Platforms or Finix, which pass card-network costs straight through and get cheaper at high volume.
- Abstract payments behind a `PaymentProvider` interface in `apps/web` so the processor can be swapped later.

## Keeping fees low
| Cost (approx., verify current rates) | Mitigation |
|---|---|
| Card processing ~2.9% + 30¢ per charge | The flat 30¢ hurts small orders, so **grow basket size**: one cart across photographers, bundles, a "one per lap" set, and nudges like "add 2 more photos for the bundle price" |
| Stripe Tax ~0.5% per transaction | **Not used at launch.** Canada-only launch uses a hard-coded GST/HST/PST rate table based on the buyer's province. Enable Stripe Tax (or a cheaper tax API) when expanding to US states |
| Connect ~$2 per active account per month, plus ~0.25% + 25¢ per payout | **Batched payouts:** weekly, or when the balance exceeds a threshold (photographer-configurable, e.g. $25 minimum) |

## Service fee formula
- `service_fee = max(min_fee, pct × subtotal) + fixed`, configurable per region. It is calculated so that after card fees, tax-tool fees, and Connect costs, LapSnap keeps its target margin. Store the fee schedule in the database, versioned, and record the version on every order.
- **Launch default: `pct = 8%`, `fixed = $0.99`, `min_fee = $0`**, i.e. `service_fee = 8% × subtotal + $0.99`. A flat percentage loses money on small orders because of the fixed per-charge card fee (see **Unit Economics**).
- **Tax:** charged on top of the photographer price plus the service fee. LapSnap is likely the collecting party as a marketplace (Canada's digital platform operator rules, and US marketplace facilitator laws). **Confirm registration and filing obligations with an accountant before launch.**
- Checkout display: `Photos (by photographer) + LapSnap Service Fee + Tax = Total`.

## Payouts
- Photographer dashboard: pending balance, payout schedule, per-order breakdown, downloadable statements, and tax forms where required.
- Refunds come out of the photographer's balance for their items. The service fee is refunded at LapSnap's discretion.

---

# Unit Economics
*Back-of-envelope estimates from approximate list prices. Re-verify Stripe and AWS pricing before launch and re-run with real data from photographer interviews.*

## Assumptions
- Typical gallery: ~2,000 published photos, ~15 MB average JPEG (~30 GB originals), ~300 racers photographed, ~25 orders.
- Ontario HST 13% charged on photographer subtotal + service fee.
- Card processing 2.9% + $0.30 on the **full charge** (photographer price + fee + tax), since photographers keep 100% of their price and LapSnap absorbs processing.
- ~$0.15 per order allowance for Connect payout costs (batched) + infrastructure.

## Variable cost per event (first year)
| Item | Estimate |
|---|---|
| S3 originals (~30 GB): Standard for 60 days, then Glacier Instant Retrieval | ~$1.50 for the first 2 months, then ~$1.50/year |
| GPU tagging (AWS Batch spot, ~10–20 min per gallery) | $0.10–0.50 |
| Preview/thumbnail/watermark Lambdas | ~$0.10 |
| CloudFront delivery (racer browsing; 1 TB/month free tier) | $0.30–1.00 |
| **Total** | **~$2–5** (~$0.15–0.20 per order at 25 orders) |

Infrastructure is minor. **Card fees are the dominant cost.**

## Net margin per order
| Photographer subtotal | Flat 12%: fee → net | **8% + $0.99 (default)**: fee → net |
|---|---|---|
| $5 | $0.60 → −$0.03 | $1.39 → $0.73 |
| $10 | $1.20 → $0.38 | $1.79 → $0.95 |
| $25 | $3.00 → $1.63 | $2.99 → $1.62 |
| $50 | $6.00 → $3.72 | $4.99 → $2.74 |

## Fixed monthly costs (early stage)
~$100–200/month for production (plus ~$30–60 for a staging environment): Amplify Hosting, Aurora Serverless v2 (0.5 ACU minimum in prod ≈ $45/month + storage; dev pauses to ~$0 compute), CloudWatch, SES email, Secrets Manager, Route 53 domain. Cognito is free up to its monthly-active-user free tier.
- **Do not deploy an AWS NAT Gateway** (~$32+/month idle plus data charges). Use public subnets for Batch tasks or VPC endpoints for S3/SQS.
- **Break-even ≈ 100–130 orders/month** at ~$1.50 net per order including staging (≈ 4–6 events at 25 orders), before founder salary.

## Margin risks & mitigations
| Risk | Mitigation |
|---|---|
| Refunds (Stripe keeps its processing fee) | Clear refund policy with reason categories; refunds deducted from photographer balance for their items |
| Chargebacks (~$15 dispute fee each) | Stripe Radar, delivery logs as evidence, keep ~0.5% reserve |
| US/international cards (~+0.8–1%) and currency conversion (~+2%) | Price US events in USD and settle to a USD balance; consider a regional fee schedule |
| PayPal (~3.5% + fixed fee) | Offer it, but monitor its share of orders; adjust the fee schedule by payment method if needed |
| Free storage grows forever, including unsold galleries | Lifecycle: Standard → Glacier Instant Retrieval at 60 days → **Glacier Deep Archive after 12 months**, restored on purchase (racer is told "ready within 12 hours"). Optional storage cap on the free tier |
| Small single-photo orders | Fixed component in the fee; basket nudges; bundles |

## Biggest lever: average order value
Moving average order size from $10 to $25 roughly doubles net per order. Prioritize bundles ("Your Whole Race", "One Per Lap"), the multi-photographer cart, and "add 2 more for the bundle price" nudges over tuning the fee percentage.

## Metrics to track from launch
Net margin per order (after actual Stripe fees), average order value, racer conversion rate (buyers ÷ racers photographed), infrastructure cost per gallery, storage GB by tier, refund and dispute rates, payment method mix.

---

# Photographer Protections
Photographers have the product that sells, so attracting them comes first. They mainly fear being **made into a commodity**: put side by side with competitors, pushed to undercut on price, and losing their brand and customers. These protections are product requirements, not nice-to-haves.

1. **They keep their own traffic.** A racer arriving through a photographer's link (`/p/[slug]/[eventSlug]`, shared posts, QR cards handed out at the race) sees **only that photographer's photos**: no competitor galleries, no cross-promotion, and the cart is limited to that photographer. Attribution is stored on the session and order (`source_photographer_id`, cookie window e.g. 7 days).
2. **Event hub is opt-in.** A gallery appears in the combined event hub, results pages, and Race Stories only if the photographer enables `hub_visibility` (on by default, clearly explained during onboarding, and changeable per gallery).
3. **No price war.** Race Story and hub pages order photos by **lap, course location, and time, never by price**. There is no "cheapest" sort and no price comparisons. Platform price floor applies.
4. **Bundles covering several photographers are opt-in.** A "Whole Race" bundle that spans photographers only includes those with `cross_photographer_bundles` enabled, with revenue split in proportion to each photographer's list prices. Non-participating photographers' photos are still visible and sold individually at their own price.
5. **Brand on every photo.** Photographer name and logo appear in the watermark, the credit line on photo pages, share cards, receipts, and download filenames, with a link to their profile everywhere.
6. **Official photographer status.** Organizers can accredit official photographers, who get a badge and priority placement within each lap/spot group.
7. **Their data, their customers.** Sales analytics by lap, spot, category, and photo. Racers can opt in at checkout to share their email with the photographer (e.g. to follow them for future events).
8. **No lock-in.** Photographers can download all their originals and sales history at any time and delete galleries.
9. **Fair dispute handling.** Takedown/opt-out requests are shown to the photographer with a reason. Refunds need a valid reason category and are capped per buyer.

---

# Privacy, Consent & Safety (Required for Launch)
- **No facial biometrics.** Embeddings are computed on rider+bike body crops (kit, helmet, bike) with faces excluded or blurred in the crop. No face templates are stored.
- **"Find My Kit" search:** the racer's query image is processed in memory and **discarded** after the search. It is never stored.
- **Rider opt-out ("Hide me"):** a racer can hide all photos tagged to them (or block tagging entirely by license ID / name + DOB). Takedown request flow for any photo.
- **Minors:** youth categories (U17 and below, configurable) are findable by bib/name only, with visual search disabled for them, and organizers can require parental-consent settings per event.
- **Retention:** define retention for raw originals (storage tiering per **Unit Economics**), embeddings (e.g. deleted N months after event), and racer search logs.
- **Compliance targets:** PIPEDA + Quebec Law 25, GDPR, Illinois BIPA (avoided by not using face biometrics). Privacy policy and photographer terms cover publishing race photos.
- **Data sources:** check each timing platform's ToS before scraping; prefer official APIs, organizer-provided exports, and partnerships.

---

# Core User Roles & Workflows

## 0. Public Landing Page, Navigation & Onboarding
- **Global Navigation:** Logo, **"Find a Race"** search, **"Browse Events"**, **"For Photographers"**, **"For Organizers"**, Sign In / Dashboard, Cart drawer with live count.
- **Landing Page (`/`):**
  - **Hero:** *"Every Lap. Every Rider. Automatically Tagged."* Search widget (race name or rider name), plus recent events.
  - **Dual CTAs:** "Find Your Race Photos" → `/events`; "Start Uploading Free — Photographers" → `/signup?role=photographer`.
  - **How It Works:**
    - *Racers:* Find your result → see your race lap by lap in photos → download high-res originals.
    - *Photographers:* Free hosting & AI tagging → auto-synced start lists & lap splits → your own prices with Stripe payouts.
    - *Organizers:* Sync your timing → photos linked to your results → revenue share.
  - **Featured Recent Events** (4–6) with discipline badges and photo counts.
  - **Race Story preview:** an animated example of a rider's lap-by-lap timeline with photos.
- **Auth & Onboarding (`/signup`, `/login`):** email/password + Google OAuth. Role at signup: **Photographer**, **Racer**, or **Organizer** (one user can hold several roles).
  - **Photographer wizard:** (1) claim `/p/[slug]`, display name, disciplines; (2) default pricing + optional "Connect Stripe" (skip allowed; balance held until connected).
  - **Racer onboarding:** name, optional license number (UCI ID / national license), followed series. Enables "notify me" and the cross-event Racer Profile.

## 1. Results-First Event Experience (Racer Storefront)
- **Event Hub (`/events/[eventSlug]`):** list of races (categories/waves) with start times, status (upcoming / live / provisional / final), photographers covering the event, and total tagged photos.
- **Race Results Page (`/events/[eventSlug]/[raceSlug]`):**
  - Official results table: place, bib, name, team, laps, total time, gap — **plus a photo count and a thumbnail for each rider**. Clicking a row opens their Race Story.
  - **Lap chart / position chart:** each rider's position per lap, with **photo markers** on the chart. Click a marker to open the photo.
  - **Race moments strip:** holeshot, winning move, bell lap, finish sprint, podium.
  - Filters: photographer, photo spot, lap.
- **Rider Race Story (`/events/[eventSlug]/[raceSlug]/[bib]`), the centerpiece:**
  - Header: name, team, category, **final place, total time, gap**, status (DNF/pulled/lapped).
  - **Lap-by-lap timeline:** for each lap/stage: lap time, position at end of lap (with ▲/▼ change), gap to leader, and **that lap's photos** grouped by photo spot.
  - Coverage gaps shown honestly ("No photos on lap 4").
  - **"Your Whole Race" bundle:** every photo of you, or a curated **one-per-lap** set.
  - **Battles:** photos where you share the frame with the riders you finished nearest to, linked to their Race Stories.
- **Photo Detail Page:** the full auto-context line (lap, position, gap, group, spot, race, photographer), **every rider in frame linked to their result**, "This is me" / "Not me" buttons, add to cart, share.
- **Search:**
  - By **bib** or **rider name** (trigram autocomplete over `race_participants`) → jumps straight to the Rider Race Story.
  - Filter by category, photographer, lap, photo spot.
  - **"Find My Kit":** upload a reference photo → pgvector similarity over body/kit/bike embeddings within the event (see Privacy).
  - **"Maybe you?"** section: low-confidence candidate photos for this rider. Racer confirmations become verified tags and training labels.
- **Racer Profile (`/r/[handle]`, opt-in):** a season timeline across events, linked by license ID or claimed results. Shows results history with photos per race and season stats.
- **Notifications:** "Notify me when my photos are ready", subscribed by bib/name before or during race day. Sends email (and optional SMS) when tagging completes or new photographers publish.
- **Sharing:**
  - Free low-res **share card** with photographer credit and a **result overlay** (e.g. *"3rd · Elite Women · Lap 4 · Ontario CX Rd 5"*), auto-cropped for Instagram Story (9:16) and feed (4:5).
  - Optional **stats overlay** on purchased downloads (lap time, position, event name), as a separate file from the clean original.
- **Cart & Checkout:**
  - Add individual photos, "Your Whole Race" bundle, or "One Per Lap" bundle. The cart can span multiple photographers, except in photographer-attributed sessions (see **Photographer Protections**). Cart items are grouped and credited by photographer.
  - Basket-building nudges ("add 2 more for the bundle price") to reduce per-transaction card fees.
  - Transparent fees: `Photos (by photographer) + LapSnap Service Fee + Tax = Total`. Card or PayPal.
  - On `checkout.session.completed`: credit each photographer's balance (transfers are batched, see **Payouts**), then deliver downloads via short-lived CloudFront signed URLs. Bundles are zipped asynchronously and emailed.
  - Refund policy and order history page.

## 2. Photographer Public Profile (`/p/[slug]`)
- Header: name/brand, avatar, cover banner, bio, home region/series, external links. Dynamic OpenGraph.
- Gallery grid of published events, filterable by **Year** and **Discipline** (`CX`, `XC MTB`, `Enduro/DH`, `Crit`, `Road`, `Gravel`). Each card has cover, event name, date, location, discipline badge, photo count.
- Settings: slug, bio, links, default watermark, default pricing.

## 3. Photographer Dashboard & Gallery Creation
- **Event lookup (Path A):** `pg_trgm` autocomplete over `events` (name, date, location, discipline, source badge). Selecting an event links the gallery and enqueues results ingestion. During race day, results are re-polled until final.
- **Custom event (Path B):** event name, date, location, discipline, plus optional Results URL / Start List URL / Lap Splits URL / **timing export upload** (CSV or Orbits/RaceResult/Webscorer formats). Creates an `events` row (`source_platform = 'custom'`) and enqueues ingestion.
- **Photo spots:** optionally name spots and drop pins on a course map; otherwise spots are auto-detected from timing residuals and the photographer is prompted to name them ("Spot B — 14:05–14:50 — name this location?").
- **Pricing & watermark:** single photo price, "Whole Race" bundle price, optional "One Per Lap" bundle price (platform minimum e.g. $5.00); watermark text/logo, opacity, placement.
- **Upload:**
  - Browser uploader using **S3 multipart, resumable, with parallel parts** and checksum dedupe.
  - **Live race-day mode:** per-gallery **FTP/SFTP endpoint** credentials for direct camera upload (most pro bodies support FTP), so photos are tagged while the race is still running.
  - Desktop uploader / Lightroom Classic publish plugin (phase 2).
  - No in-browser editing. Photographers edit in their own tools before uploading.
- **Tagging Review Dashboard (results-aware):**
  - Photos grouped by **race → lap → spot**, with each rider box, OCR candidates, confidence, and tag source.
  - Quick-fix UI: bib autocomplete restricted to that race's roster, plus "apply to burst" for consecutive frames.
  - **Coverage report:** "You have photos of 61/75 riders in Elite Men. Missing: #14, #22, …" and photos per lap/spot.
  - **Clock & spot panel:** solved offset per camera body, residual plot, and manual override ("my camera was 1h ahead").
  - Every manual correction is saved as a labelled training example.

## 4. Organizer Portal
- Claim an event (verified by domain/email or admin approval), manage races/categories and start times.
- Upload/sync start lists and timing exports; mark results provisional/final.
- Accredit official photographers; set event-wide defaults (minimum price, youth privacy settings).
- **Embeddable widget** for the race website: results table with photo links, or a gallery strip.
- Revenue share configuration and payout reporting.
- Optional **Photo Pass** sold during registration (pre-paid "Whole Race" bundle per rider, redeemed automatically once tagged).

---

# Workers
TypeScript Lambdas live in `services/ingest`; Python services live in `services/tagging`. Shared TypeScript logic (adapters, normalization, race-context maths) lives in `packages/core` so it can be unit-tested and reused by the web app (e.g. previewing a custom results URL before saving).

1. **`event-directory-syncer`** (EventBridge cron → TypeScript Lambda)
   - `EventAdapter` TypeScript interface with an implementation per platform. **MVP adapters, in priority order: Zone4, racetiming.ca, CrossMgr output, then Webscorer** (results, start lists, and lap splits where published), then **Race Roster** (mainly registration/start lists). Plus CSV/export upload for everything else. Check each platform's ToS; approach local timing companies about partnerships, since they hold the lap-split data. Later: CCN, CrossResults, RaceResult, BikeReg.
   - Retry/backoff HTTP, parse and validate with a Zod `EventListing` schema, upsert `ON CONFLICT (source_platform, external_event_id) DO UPDATE`.
2. **`results-scraper`** (SQS → TypeScript Lambda)
   - Fetches races/categories, start lists, results, and **passings/lap splits** for an event. Sources: platform adapter, custom URL, or uploaded file (S3, parsed with `csv-parse`).
   - Heuristic HTML table parser fallback (auto-detects `Place`, `Bib`, `Name`, `Team`, `Category`, `Time`, `Lap N` columns).
   - Parsers for common timing exports (Orbits passings, RaceResult, Webscorer CSV).
   - Stores raw payload in S3, normalizes into `races`, `race_participants`, `passings`; records a `results_revision`.
   - Then enqueues **`race-context`**.
3. **`race-context`** (SQS → TypeScript Lambda)
   - Computes per-passing derived metrics: lap time, position at passing, gaps, group membership; handles lapped/pulled riders.
   - Labels race moments (holeshot, lead changes, winning move, bell lap, finish).
   - If the event has tagged photos, enqueues **`timing-solver`**. Runs on every results revision.
4. **`timing-solver`** (SQS → Python Lambda, numpy/scipy)
   - (Re)solves clock offsets + spot lags per camera body and (re)resolves race moments (lap, position, gap, group) for all tagged photos. Runs after every `race-context` run and after each tagging batch.
5. **`preview`** (S3 event → TypeScript Lambda, `sharp` + `exifr`)
   - EXIF extraction (`DateTimeOriginal`, `SubSecTimeOriginal`, `OffsetTimeOriginal`, `BodySerialNumber`, GPS), thumbnail + watermarked preview generation to `derivatives/`, writes the `photos` row.
6. **`photo-tagging-worker`** (SQS → AWS Batch GPU job, per gallery batch, Python + ONNX models)
   - **Step 1 — Rider detection:** detect `person` + `bicycle` and associate them into rider units (dense pelotons and solo shots).
   - **Step 2 — Number detection + OCR:** a fine-tuned detector with classes `bib`, `hip_number`, `plate`, `frame_number` locates number regions. Bootstrap its training data using heuristic zone crops (handlebar plate, left/right hip, seatpost/frame triangle) plus the review-dashboard corrections. OCR is digits-only and **constrained to the race roster** (edit-distance match against valid bibs).
   - **Step 3 — Burst tracking:** link the same rider across consecutive frames (timestamp proximity + box IoU) and vote on the number across the burst.
   - **Step 4 — Re-identification:** body/kit/bike embeddings (OSNet/DINOv2, faces excluded) for every rider crop. **Cluster** all crops in a race (HDBSCAN), then propagate confident bib labels through clusters. Chain matches in lap order, because CX/MTB kits get progressively muddier.
   - **Step 5 — Timing fusion:** run the `timing-solver` in-process; use each rider's expected passing window at that spot to re-score candidates. Final confidence = fusion of OCR, re-ID, burst, and timing evidence.
   - **Publishing policy:** auto-publish tags at high precision (target ≥ 98%). Lower-confidence candidates go to the "Maybe you?" list and the review queue.

---

# Database Schema Outline (Drizzle schema + migrations in `packages/db`)
Extensions: `pg_trgm`, `vector`, `citext`. All timestamps `timestamptz` (UTC).

- **Identity:** `users`, `user_roles`, `photographer_profiles`, `racer_profiles` (license_id, handle, privacy settings), `organizer_profiles`, `rider_identities` (links participants across events to a racer profile).
- **Events & results:**
  - `events` (canonical; `source_platform`, `external_event_id`, name, dates, location, discipline, status, optional series, `media_accreditation_required` + info URL; GIN trigram index on name + location).
  - `races` (event_id, category/wave name, discipline format `laps | stages | runs | point_to_point`, scheduled start, actual start, expected laps, status `upcoming | live | provisional | final`).
  - `race_participants` (race_id, bib, name, team, category, license_id, status `finished | dnf | dns | dsq | pulled | lapped`, final place, total time, laps completed; unique `(race_id, bib)`; trigram index on name).
  - `timing_points` (race_id, name, type `lap_line | stage_start | stage_finish | checkpoint | finish`, course position).
  - `passings` (participant_id, timing_point_id, lap_or_stage_number, passing_time, elapsed_ms, lap_time_ms, position_at_passing, gap_to_leader_ms, group_id).
  - `race_moments` (race_id, type, lap, time window, participant_id).
  - `results_revisions` (event_id, source, fetched_at, raw_payload_s3_key, is_final).
- **Galleries & photos:**
  - `galleries` (photographer_id, event_id, pricing, watermark config, processing state, `hub_visibility`, `cross_photographer_bundles`).
  - `photo_spots` (gallery_id, name, lat/lng or course position, time range, solved `spot_lag_fraction`).
  - `camera_clock_offsets` (gallery_id, camera_serial, valid_from, valid_to, offset_ms, residual_ms, n_matches, manual_override).
  - `photos` (gallery_id, s3 keys, captured_at_raw, captured_at_corrected, camera_serial, gps, photo_spot_id, burst_id, width/height, status).
- **Tagging:**
  - `detected_riders` (photo_id, bbox, number_region bboxes, ocr_candidates jsonb, embedding `vector(…)` with HNSW cosine index, cluster_id).
  - `photo_tags` (photo_id, detected_rider_id, participant_id, source `ocr | reid | burst | timing | manual | racer_confirmed`, confidence, state `auto | possible | confirmed | rejected`, **race_id, lap_or_stage_number, position_at_capture, gap_to_leader_ms, group_id, race_moment_id**).
  - `training_labels` (from manual fixes and racer confirmations).
- **Commerce:** `carts` (source_photographer_id for attributed sessions), `orders` (payment_provider, fee_schedule_version, buyer province/state, tax breakdown, source_photographer_id, buyer_shared_email_with jsonb), `order_items` (photo or bundle, photographer_id, list price, bundle revenue share), `fee_schedules` (versioned, per region), `tax_rates` (region, type GST/HST/PST/sales, rate, effective dates), `photographer_balance_ledger` (credits, refunds, transfers; append-only), `payouts` (batched Stripe transfers), `photographer_payout_settings` (schedule, minimum threshold), `photo_passes`, `organizer_revenue_shares`.
- **Privacy & notifications:** `rider_optouts`, `takedown_requests`, `photo_notifications_subscriptions` (event/race, bib or name, contact).

---

# Testing & CI/CD

## Testing strategy
Every package ships with tests from the first commit. Money logic and race-context maths get the most rigour, because a bug there either loses money or puts the wrong rider in the wrong lap.

| Layer | Tooling | What's tested |
|---|---|---|
| **`packages/core` unit tests** | Vitest + `fast-check` (property-based) | Fees, tax, bundle revenue splits, and payout ledger maths (**100% branch coverage required**). Race-context maths: positions, gaps, groups, lapped/pulled riders, with property tests such as "positions at each lap are a permutation 1..N" and "gaps are never negative" |
| **Results parsers** | Vitest + saved fixtures | Golden-file tests using real saved HTML/CSV pages from Zone4, racetiming.ca, Webscorer, and Race Roster (`packages/core/fixtures/`). Every parser bug found in production adds a new fixture |
| **Database (`packages/db`)** | Vitest + **Testcontainers** (`pgvector/pgvector` Postgres image) | Migrations apply cleanly from empty; trigram search and HNSW queries return expected results; unique constraints and upsert idempotency hold |
| **Lambdas (`services/ingest`)** | Vitest + Testcontainers + mocked S3/SQS (`aws-sdk-client-mock`) | Handler-level tests: SQS message in → database rows out; redelivering the same message gives the same result (idempotency) |
| **Web components** | Vitest + React Testing Library | Race Story timeline, results table, cart and fee breakdown, review dashboard |
| **End-to-end** | **Playwright** | Critical journeys against a seeded database: search bib → Race Story → add to cart → Stripe test-mode checkout → download link; photographer signup → create gallery → upload → review → publish; opt-out hides photos |
| **Stripe** | Stripe test mode + saved webhook fixtures | Signature verification, duplicate webhook delivery, multi-photographer orders credit each balance correctly, refunds |
| **Python (`services/tagging`)** | pytest, ruff, pyright | Unit tests for the timing solver (synthetic races with known clock offsets and spot lags must be recovered within tolerance) and the OCR roster constraint. **Contract tests** against a database migrated by Drizzle |
| **ML accuracy gate** | pytest + benchmark set in S3 | Runs the full tagging pipeline on the labelled benchmark (Phase 0b). **Fails if auto-publish precision < 98%** or recall/race-moment accuracy drops more than 2 points from the last baseline. Results are posted as a PR comment |
| **Infrastructure** | `aws-cdk-lib/assertions` + **cdk-nag** | Buckets are private and encrypted, no public RDS, DLQs on every queue, no NAT Gateway, least-privilege IAM |

**Scraper canaries:** a nightly scheduled workflow runs each adapter against a few known live event pages and alerts (GitHub issue + email) if a parser returns zero rows or fails Zod validation. Timing sites change their HTML without warning.

## GitHub Actions pipelines
**AWS authentication:** GitHub OIDC → IAM roles (no long-lived AWS keys in GitHub). **Separate AWS accounts for staging and production** (AWS Organizations).

**1. Pull request (`ci.yml`)**, running jobs in parallel and only for workspaces affected by the change:
- Lint and format: ESLint, Prettier, ruff.
- Typecheck: `tsc --noEmit` across workspaces, pyright.
- Unit tests: Vitest, pytest.
- Integration tests: Testcontainers Postgres (Docker is available on GitHub-hosted runners).
- **Migration check:** `drizzle-kit check` plus "generating a migration produces no diff" (catches schema edits without a migration).
- **Python contract tests** against the Drizzle-migrated database.
- Build: `next build`, esbuild Lambda bundles, tagging Docker image (built, not pushed).
- Infrastructure: `cdk synth` + cdk-nag, and **`cdk diff` against staging posted as a PR comment**.
- E2E: Playwright against the app running in CI with a seeded database and Stripe test mode.
- ML accuracy gate: only when `services/tagging/**` changes (needs a GPU runner or a call to an AWS Batch job; on-demand to control cost).
- Security: CodeQL, `npm audit` / `pip-audit`, GitHub secret scanning.
- **Branch protection on `main`:** all required checks green and at least one review.

**2. Merge to `main` → deploy to staging (`deploy-staging.yml`):**
1. Build artifacts once: Lambda bundles, and the tagging image pushed to ECR tagged with the git SHA.
2. **Run database migrations** with the migration Lambda (Data API, bundled with the migration files), run automatically by a CDK Trigger during `cdk deploy`, before the import Lambda is updated.
3. `cdk deploy` all stacks to the staging account.
4. Deploy the web app to the staging Amplify branch.
5. **Smoke tests:** a Playwright smoke suite against the staging URL.

**3. Release → production (`deploy-prod.yml`):**
- Triggered by a GitHub Release / version tag, gated by a **GitHub Environment with required manual approval**.
- Promotes the **same artifacts** (same image SHA, same bundles) tested in staging; same order: migrate → infra → web → smoke tests.
- Automatic rollback: Lambda aliases with CodeDeploy canary for workers; Amplify redeploys the previous build on smoke-test failure.

**4. Scheduled (`nightly.yml`):** scraper canaries, full ML benchmark, dependency audit.

**Dependency updates:** Renovate (or Dependabot) with grouped weekly PRs; patch updates auto-merge when CI is green.

## Migration safety rules
- **Expand / contract only:** every migration must be backward-compatible with the currently deployed code (add columns as nullable, backfill, switch code, then drop old columns in a later release). The web app, TypeScript Lambdas, and the Python worker deploy at slightly different times.
- No destructive migration (drop/rename) without a two-release sequence.
- Automated Aurora snapshots before every production migration.

## Environments
| Environment | Purpose | Notes |
|---|---|---|
| Local | Development | `docker compose` with Postgres + pgvector and LocalStack (S3/SQS); seed script loads a real public race with lap splits |
| PR preview (optional) | Review UI changes | Amplify preview branches pointing at the staging backend |
| Staging | Integration + smoke tests | Separate AWS account; smallest instance sizes (~$30–60/month extra) |
| Production | Live | Separate AWS account; manual approval to deploy |

---

# Implementation Plan

## ⭐ 2027 Season 1 Plan (this is the active plan)
**Context:** LapSnap is a side project built for fun by a long-time Ontario racer. **Deadline: live for the first 2027 O-Cup (MTB XC)**, then road/crit through the summer, then CX in the fall.

**Open platform:** the O-Cup is the *launch target*, not a restriction. **Any photographer can sign up and create a gallery for any cycling race** (sanctioned or not, any series, any province or country). Nothing in the product, data model, or importers is O-Cup-specific. Everything below this section (Phases 0–4) is the long-term roadmap; build only what Season 1 needs.

### What we know about the O-Cup (from the 2026 MTB O-Cup tech guides)
- **Dates:** 2025 opened May 10–11; 2026 opened May 16–17 (Highlands Nordic, Duntroon), with Hardwood on June 20–21. The 2027 calendar isn't published yet, so **plan for a mid-May 2027 opener**.
- **Format:** each weekend has **XCC short track on Saturday** (short laps, many passes per rider, so lots of photos per rider) and **XCO on Sunday** (2–4 laps by category). Riders start in waves/pens with published start times and lap counts per category.
- **Timing varies by round:** **Zone4** (Hardwood) and **CrossMgr** software run by the host club (Highlands, results posted on the club's site). racetiming.ca is also common in Ontario. Final results are also posted on the Ontario Cycling website. → Season 1 importers, in priority order: **1. Zone4, 2. racetiming.ca, 3. CrossMgr output**, plus CSV upload for any other race.
- **What each importer actually gets (built and tested Dec 2026):**
  - **Zone4:** results pages embed the whole race as JSON, with **exact lap crossing timestamps and recorded wave start times**. Best case: photos line up with laps directly.
  - **racetiming.ca is powered by RaceResult** (my.raceresult.com), so the importer also works for any timer using RaceResult. Public data has **lap durations to the second but no clock times or wave start times**. Each wave's start time must come from the schedule / photographer at gallery setup, then gets refined by the timing solver (an unknown wave start is just another time offset to fit, like a camera clock).
  - **CrossMgr** pages embed the full race as JSON: each rider's lap crossings to the millisecond, the race start (local time, no time zone, so the event's zone is assumed, default America/Toronto), and statuses including CX "pulled" riders. Results sites often publish a **SeriesMgr** standings page; pasting it imports every race page it links to.
  - **Imports are re-runnable.** The exact source document is archived in S3 (content-addressed), so improved parsers can re-process old events. A re-import of identical data is skipped. A start time entered by hand (or solved from photos) is kept when later re-imports don't know it, and passings become clock-tied the moment a start is known.
- **Series plates:** riders keep **the same plate number all season** (separate plates for XCC and XCO). This is great for tagging and lets LapSnap link a rider's photos across every O-Cup by plate number.
- **Registration is on CCN** (ccnbikes.com), a possible source of start lists before results exist.
- ⚠️ **Media accreditation:** Ontario Cycling requires accreditation for anyone creating content with professional equipment or **selling content** at O-Cups (request it about 8 days before registration closes). At O-Cups and other events with this rule, accreditation is the photographer's responsibility, not a LapSnap gate: events can carry a `media_accreditation_required` flag with a link, and the gallery form asks the photographer to confirm they're accredited. **Build a relationship with Ontario Cycling's media/events team early:** they control access, and an official partnership (e.g. "Photos" links from OC results) would be a huge boost.

### Why MTB XC first is a gift
Front number plates on the handlebars are large, flat, and face the camera, which is the easiest OCR case. Riders are spread out (not pelotons), and XC has laps with published lap times. Crit hip numbers and muddy CX come later, once the pipeline has learned from real data.

### Season 1 scope
**In:**
- Photographer signup (Cognito) and profile page `/p/[slug]`.
- Event setup for **any cycling race**: pick from the event list or create one manually, then import results from **Zone4, racetiming.ca, or CrossMgr output**, or CSV upload. Supports multi-race weekends (e.g. XCC + XCO).
- Browser multipart upload.
- **Tagging v1:** rider detection → plate detection/OCR → roster constraint → burst voting → **simple clock-offset + spot-lag solver** (median/robust fit, which delivers the lap/position link).
- Simple review UI: fix/add bibs, apply to burst.
- **Race Results page with photo counts → Rider Race Story (lap-by-lap with photos) → Photo page.** This is the differentiator, so it ships in v1.
- Search by bib or name.
- Stripe Checkout (Separate Charges & Transfers), 8% + $0.99 fee, Ontario HST, emailed download links.
- **Simple share card** (photo + "Lap 3 · 5th · O-Cup Hardwood" + photographer credit) for Instagram/Strava. This is the growth engine.
- Opt-out / takedown form (manual handling is fine at first).
- Landing page.
- CI (lint, typecheck, unit + integration tests) and a deploy pipeline.

**Out (later, in this order):** hip-number + peloton handling (before road/crit season), CX mud re-ID clustering (before CX), Find My Kit, organizer portal, photo passes, Pro tier, FTP live upload, racer profiles, lap charts, "Maybe you?" flow, more adapters.

### Before launch: open items (added Dec 17, 2026)
The refund policy (`/refunds`) and photographer terms (`/terms/photographers`) are live drafts. These are still to do:
- **Support mailbox:** set up `support@lapsnap.ca`, or change `SUPPORT_EMAIL` in `apps/web/src/lib/policies.ts`. Both pages send people there.
- **Lawyer review** of both pages, especially the refund clawback (terms §5) and the consumer-law line in the refund policy.
- **Confirm the commitments:** goodwill refunds paid by LapSnap, 30-day refund window, 180-day clawback window, 90-day negative balance, 30 days' notice of terms changes, buyers' personal-use licence.
- **Refund processing:** handle Stripe `charge.refunded` and `charge.dispute.*` webhooks, write `refund_debit` ledger entries per photo, reverse them when a dispute is won, and close downloads for single refunded photos (today only a fully refunded order closes).
- **Refund reasons:** a reason category on every refund, shown with the photo on the photographer's payouts page (promised in terms §5).
- **Record terms acceptance:** store when each photographer agreed and to which version; ask existing photographers to accept.
- **Leaving LapSnap:** self-serve account closure and export of originals and sales history (promised in terms §7).
- **Tax:** confirm GST/HST obligations with an accountant (see **Payments & Fees**).
- **Open to all of English Canada:** event time zones, region filtering and the before-launch discovery work, and provincial sales tax confirmed (see **Regions** and **Discovery across regions and years**).
- **Kit matching model:** the Youtu ReID model is trained on non-commercial datasets; train or license a commercially usable re-ID model before charging for kit-matched photos.

### Regions: other provinces and the US (added Dec 18, 2026)
**Open to all of English Canada at launch; promote in Ontario.** Being *open* in a region (a photographer there can sign up and sell) costs little; *launching* there (recruiting photographers, organizer and results access, marketing) is the expensive part, and an empty region looks dead. So:
- **At launch:** any photographer in English Canada can use LapSnap. Promote only in Ontario, where it can be filled with photographers and Race Stories.
- **Other provinces are invitations:** when a photographer elsewhere signs up and does well, that region gets a push (importers for its timers, outreach, marketing).
- **Quebec:** French is legally required before opening to Quebec riders. Decide whether it happens before launch or in year 2.
- **US:** after the fall 2027 decision point.

Let photographer demand decide timing: a keen photographer in a region matters more than market size on paper.

What depends on what:
- **The buyer's location** decides sales tax (place of supply for digital goods). Checkout already asks for the province.
- **The race's location** decides time zone, results sources, media accreditation and language.
- **The photographer's country** decides their Stripe account and payout currency.

Already in place: per-province tax table (GST/HST verified; BC PST, SK PST, MB RST and QC QST included but unverified, so not charged until an accountant confirms), `events.country` and `events.region`, a currency on every gallery, and a per-currency payout ledger. Media accreditation is a per-event flag, not Ontario-specific.

**Before launch (needed to open English Canada):**
- **Event time zone:** events have none, and CrossMgr imports assume America/Toronto. Add `events.timezone`; a BC race would otherwise be 3 hours off.
- **Region filtering and discovery:** see **Discovery across regions and years** below, so riders see their region's events first.
- **Provincial sales tax:** the accountant confirms BC PST, SK PST and MB RST on digital photos (buyers from those provinces can already buy).

**Groundwork to do in Season 1 (cheap now, expensive later):**
- **One currency per checkout:** a cart can't mix CAD and USD galleries.
- **Stripe account country from the photographer**, not hard-coded `'CA'` in `createConnectAccount`.
- **Translation setup:** move UI text into message files (English only at first), so French is translation, not a rewrite.

**BC and Alberta (open at launch; first to promote after Ontario):** same currency, tax setup and payouts. Zone4 (already imported) is common out West. Needs the time zone fix; research which other timers western races use.

**Quebec (when ready to go bilingual):**
- Quebec's language law requires a French version of a commercial site selling to Quebec consumers: UI, emails, share cards, and the terms and refund policy.
- French UI: drafted by Claude, reviewed by a Quebec French speaker. Terms and refund policy: professional translation.
- Locale formatting: dates ("25 oct. 2026"), prices ("12,00 $"), ordinals ("1er, 2e").
- QST: sellers outside Quebec may need to register once Quebec sales pass $30k. Confirm with the accountant.
- Research which timers Quebec races use (Coupe du Québec, etc.); CSV upload as the fallback.

**US (after the fall 2027 decision point):**
- **Ask Stripe first** whether a Canadian Connect platform can pay US photographers. If not, a US entity or Stripe account is needed.
- Price US events in USD with a USD balance (avoids ~2% conversion; US cards cost ~1% more).
- State sales tax: about half the states tax digital photos, and marketplace facilitator laws require collection once sales into a state pass its threshold (commonly $100k or 200 orders a year). Track sales by state from day one; enable Stripe Tax before reaching a threshold. Checkout needs a state picker.
- Privacy: confirm with a US lawyer that kit/body re-ID isn't "biometric" under Illinois (BIPA), Texas and Washington law. The kit matching model licence matters more too.
- Results: RaceResult is already imported; research other US timers.
- Start near the border and with US photographers who already know LapSnap.

### Discovery across regions and years (added Dec 18, 2026)
As built, lists and search are global and newest-first: fine for one province and one season, not for several of each.

**Problems as data grows:**
- Home "Recent events" shows the newest events anywhere, including results-only events with no photos.
- The events page is one flat list (no region, discipline or year filters).
- Plate search matches every rider with that plate in every race, region and year; name search lists a person once per race.
- The same race across years (Christie Cross 2025/2026/2027) isn't linked.
- Photographers pick an event by searching every event by name.

**Plan:**
1. **Region everywhere:** guess the visitor's province/state from the CDN's viewer-region header, show it as "Ontario ▾", remember the choice in a cookie. Photographers set a home region on their profile.
2. **Home page shows only events with photos:** "New photos near you" and "This season", nearest region first.
3. **Events page filters:** region, discipline, year, series; "has photos" on by default; grouped by month.
4. **Series and seasons:** series pages (e.g. "O-Cup 2027" with every round); each event links "Other years: 2025 · 2024". Event slugs already include the year, so old links never break.
5. **Search ranking:** results with photos first, then recent seasons, then the visitor's region. Plate searches default to the last 12 months ("show older" for the rest). Name searches group by person ("Robert Meneguzzi: 6 races, 23 photos").
6. **Rider history:** one page per rider across all their races, matched by name and region: a light version of racer profiles, and the reason riders come back in year 3.
7. **Photographer event picker:** their region's recent and upcoming events first, with date and location, and a warning when an event already exists (same results link).

**When:** before launch: 1 (region filtering, needed to open English Canada), 2, 3 and the ranking in 5. During Season 1: 4 and 7. Year 2: grouping by person in 5, and 6.

### Idea for later: publish photos as they're ready, and upload from the camera (added Dec 18, 2026)
Not planned yet; keeping publishing simple for launch. The question: if the goal is photos out fast, why hold back a whole gallery until "Publish"?

**What publishing protects against:** wrong tags (selling rider A a photo of B: refunds and lost trust), bad frames (blurry, duplicates; the photographer's name is on every photo), and photos that shouldn't be public (bad crashes, minors, removal requests). None of these needs the whole gallery held back.

**Per-photo publishing:** the photographer turns the gallery on once (prices from profile defaults); each photo goes live when its tag is confident (an exact plate read matching the start list, or confirmed by the photographer). "Could be", kit-only and untagged photos wait in the review queue; one key hides any photo. Publishing stops being a step and the photographer's job becomes clearing the leftovers. Helps everyone, including laptop uploads from the car park.

**Upload straight from the camera (FTP):** Sony (a1, a9 III, a7 IV), Nikon (Z8, Z9) and recent Canon bodies can send to an FTP server over Wi-Fi or a phone hotspot while shooting.
- Cell coverage at MTB venues is often weak; suits crits and city cyclocross better.
- Most shoot RAW and edit later; cameras send JPEGs. Usual pattern: send only photos rated/protected in-camera. A later edited upload must replace the JPEG and keep its tags (match on filename and capture time).
- AWS Transfer Family bills per endpoint-hour whether used or not; a small FTP/SFTP server of our own (login per gallery), a "watch this folder" laptop uploader, or the camera's phone app plus the phone browser are all cheaper.
- Bonus: live uploads let us check the camera clock offset early.

**If photos go live mid-race:** results arrive later, so photos go live on plate + start list and the Race Story fills in laps when results are imported. Email riders once after a quiet period, not per photo. Mistakes are public sooner, so set the auto-publish threshold from the tagging benchmark.

**Order, if we do it:** (1) per-photo publishing with auto-publish for confident tags; (2) measure time-to-live and how many auto-tags photographers later corrected (also gives an honest "same day" figure for the Photographers page); (3) camera FTP or a folder uploader once a photographer asks. Ask photographers first: JPEG at races, or RAW and edit later?

**Open questions:** go live on exact plate reads with no review, or at the end of each wave once its riders are reviewed?

### "Could be" comparison strip (built Dec 18, 2026)
Checking a suggestion takes far longer than the suggestion itself: Derek cross-referenced participant lists and Race Story pages to tell lookalikes apart (same kit, different socks; gloves; glasses; facial hair).

**Built:**
- Move "Could be" out of the tag box; the tag box becomes a plain typeahead (still ranking suggested riders first when typing).
- In the photo viewer, a strip beside the photo (under it on phones): a close crop of the unknown rider (click to enlarge) next to 2–3 crops of each candidate from their confirmed photos, with name, plate and team. Crops come from the stored rider boxes, as share cards do.
- Keys, from the empty tag box (digits and letters are plates and names, so not `1`/`2`/`3`/`X`): `↑`/`↓` choose, `↵` yes, `⇧⌫` not them, `Space` compare side by side, `[`/`]` other unknown riders (box drawn on the photo; click a box to switch). "Not them" is stored as a rejected tag.
- Flag teammates in the same kit: "Same kit as 441: check socks, gloves, glasses."
- Grid tiles show a small "219?" badge. Split "Needs a tag" into "Has suggestions" and "No suggestions" (needs suggestions computed for the whole gallery, not on focus).
- Every confirmed tag becomes another reference crop for that rider.

**Waiting on capture-time data (file until we have it):** use the clock to rule candidates out. Neighbouring photos (a burst 2 s apart tagged 219 is probably 219), and where each rider was on course at the photo's time from the timing results ("441 was on lap 3 here; 458 had finished"). Check against the tagging benchmark how often each would have picked the right rider before building.

### Simplifications for a side-project budget
| Full plan | Season 1 |
|---|---|
| AWS Batch GPU spot for tagging | **Python Lambda container image with ONNX on CPU**, fanned out per batch of photos (small ONNX models keep the image ~1–2 GB). Zero idle cost; move to GPU Batch when volume demands it |
| Separate staging + prod AWS accounts | **One AWS account, two CDK stages (`dev`, `prod`)**; split accounts later |
| RDS in a VPC + RDS Proxy + VPC endpoints | **Aurora Serverless v2 + Data API** (HTTPS, no VPC wiring; dev pauses when idle) |
| Playwright E2E across all journeys | Playwright for the **one money path** (bib search → Race Story → checkout → download); unit/integration tests everywhere else |
| Five results adapters | **Three** (Zone4, racetiming.ca, then CrossMgr) + CSV upload |
| Target infra cost | **~$50–100/month** |

### Timeline (about 15 weeks; adjust once the first O-Cup date is confirmed)
| When | Build | People / outside work |
|---|---|---|
| **Dec 15 – Jan 15** | Repo + CI, Drizzle schema, local docker stack, **Zone4 + racetiming.ca** results importers + race-context maths (tested on real 2026 Ontario results across MTB, road, crit, and CX) | Over the holidays: ask 2–3 photographer friends for **their 2026 O-Cup photos** (benchmark + launch content). Quick chats using the interview script |
| **Jan 15 – Feb 28** | Tagging v1 on 2026 O-Cup photos; clock-offset solver; measure precision | Talk to **Ontario Cycling** (media accreditation, "Photos" links from OC results), **Zone4, racetiming.ca**, and CrossMgr host clubs |
| **March** | Web: upload, review UI, results page, Race Story, photo page, search; CrossMgr importer | Confirm 2–3 launch photographers for the first 2027 O-Cup |
| **April** | Stripe checkout + downloads, share cards, landing page, prod deploy | **Soft launch: publish the 2026 O-Cup galleries with Race Stories** so racers can see their 2026 season, and post on Strava/Instagram/club chats to build buzz before the season |
| **May** | Bug fixes, race-day dry run | **First live 2027 O-Cup** 🎉 |
| **June – Aug** | Hip numbers + timing fusion for pelotons | Road/crit season |
| **Aug – Sept** | Re-ID clustering for mud | CX season |

### Your unfair advantages, used deliberately
- **Your name in the scene:** photographers and organizers will take your call. Use it for photos, results access, and launch partners.
- **Launch with last season:** 2026 photos + 2026 results mean real Race Stories exist on day one, so nobody sees an empty site.
- **You race the O-Cups:** test the product on yourself every weekend, and stand at the finish getting feedback.
- **Strava/Instagram followers + club chats:** share cards with results overlays are made for exactly this audience.

### Season 1 success = fun + proof
At least 3 photographers using it, at least 10 events published (O-Cups plus any other races photographers bring), racers sharing Race Story cards, and infrastructure costs covered by fees. Money beyond that is a bonus.

### Season 1 decision points (fall 2027)
Review three signals after the season to decide whether to keep it a fun side project or grow it:
1. **Buyer conversion:** share of photographed racers who buy (strong: ≥ 10%).
2. **Photographer retention:** photographers who publish a second, third, and fourth event (strong: most of them do).
3. **Inbound interest:** an organizer, timing company, or registration platform asks to work with LapSnap.

All three strong → pursue the growth and partnership paths below. Otherwise → keep it fun, keep costs covered, keep improving it for the community.

---


## Phase 0a — Photographer discovery (in parallel with 0b)
Interview 8–10 race photographers using [PhotographerInterviewScript.md](PhotographerInterviewScript.md). Validate the fee model, the cart that spans photographers, Photographer Protections, and the race-day upload workflow before Phase 2 UI work. Recruit 3–5 launch photographers from these conversations, along with sample race photos for the benchmark.

## Phase 0b — Prove the tagging (2–3 weeks, do this first)
1. Collect and hand-label a **benchmark set of 3–5k real photos** across CX, crit, XC MTB, and road, with matching official results + lap splits.
2. Build an offline pipeline: detection → number detection/OCR → roster constraint → burst voting → re-ID clustering → **clock-offset + spot-lag solver** → race-moment resolution.
3. Report precision and recall per discipline and **race-moment accuracy** (correct lap and position). Gate: ≥ 98% precision on auto-published tags.

## Phase 1 — Foundations
0. **Repo + CI first:** npm workspaces skeleton, lint/typecheck/test tooling in every package, `ci.yml` with branch protection, local `docker compose` stack, GitHub OIDC roles. All later code lands with tests.
1. **Database schema:** Drizzle schema + migrations in `packages/db` per the outline above (extensions, trigram + HNSW indexes via custom SQL migrations, all tables). Export a `db/schema.sql` snapshot after each migration for reference.
2. **`infra/lib/lapsnap-stack.ts`:** S3 buckets, CloudFront (signed URLs), SQS + DLQs, EventBridge cron, Aurora Serverless v2 + Data API, Cognito user pool, Amplify Hosting app, TypeScript (`NodejsFunction`) and Python Lambdas, AWS Batch GPU compute environment + job queue + job definition.
3. Workers: `EventAdapter` interface + Zone4 adapter + heuristic table parser + timing export parsers (`packages/core`); `results-scraper`, `race-context`, `preview` (TypeScript); `timing-solver` and ONNX `photo-tagging-worker` (Python).

## Phase 2 — Core loop (MVP launch)
Photographer onboarding → event lookup / custom event → multipart upload → tagging → results-aware review dashboard → publish → **Race Results page with photo counts → Rider Race Story → Photo Detail** → bib/name search → multi-photographer checkout (Separate Charges & Transfers, Canadian tax rate table, 8% + $0.99 fee schedule) → downloads. Plus landing page, `/p/[slug]`, opt-out/takedown, notify-me subscriptions.

## Phase 3 — Growth
Lap/position chart with photo markers, share cards with result overlays, "Maybe you?" + racer confirmations, Racer Profiles, Organizer Portal + embed widget, live FTP upload, coverage report.

## Phase 4 — Expansion
Find My Kit search, Photo Pass at registration, team/sponsor commercial licenses, prints via a partner lab, season passes, Lightroom plugin, more platform adapters, Track/Velodrome.

## Launch strategy
Start in one region and series (e.g. Ontario CX + local crit series) with a handful of photographers and 1–2 organizer partners, and nail the end-to-end experience there: photos live and linked to results **within 60 minutes of the finish**.

---

# Down the Road: Partnerships & Exit Options
*Not part of Season 1. This is context for long-term decisions, so the product doesn't close off these paths.*

## Who might partner with or acquire LapSnap
No single target. Keep several options open:
| Type | Examples | What they'd value |
|---|---|---|
| **Registration platforms** | Race Roster (owned by ASICS, actively acquiring US registration platforms as of 2026), CCN (O-Cups and much of Canadian cycling), RunSignup, BikeReg, and others | Photo passes sold at registration checkout (extra revenue per participant), photos linked to their results |
| **Timing companies** | Zone4, racetiming.ca, other regional timers | Photos on their results pages as a differentiator; LapSnap already ingests their lap data |
| **Race-photo companies** | Existing endurance photo platforms | Results-linked tagging technology, cycling-specific OCR/re-ID, photographer network |
| **Series / federations** | Provincial associations, national series, event groups | Official photo platform for their events, media accreditation integration |

## What makes LapSnap attractive to any of them
- **Sport-neutral core:** the timing model (laps, stages, checkpoints) and bib OCR also fit **running, triathlon, nordic skiing, and gravel**. Run a **running/triathlon pilot** after cycling is proven; registration platforms' volume is mostly running.
- **Integrations as relationships:** build registration-platform integrations (import start lists, sell photo passes at their checkout) and timing integrations. Acquisitions usually start as partnerships that produce visible revenue.
- **The Race Story / results link** is the differentiator. Keep it the best in the market.
- **Metrics from day one:** events, photographers, racers photographed, conversion, revenue, repeat photographers, in a simple dashboard.

## Due-diligence readiness (cheap to do now, expensive later)
- **Already incorporated: LapSnap is operated by Dealer Gear Inc.** All code, models, and trained weights are owned by the company (IP assignment for any contributors).
- **Decide early (with an accountant): keep LapSnap inside Dealer Gear Inc., or put it in its own corporation** (e.g. a subsidiary). If Dealer Gear has other business activities, a buyer may want to buy only LapSnap. A separate corporation makes a clean **share sale** possible and keeps LapSnap's finances separate. Canadian tax treatment, including whether the Lifetime Capital Gains Exemption on qualifying small business shares could apply, depends heavily on this structure. Much easier to set up before revenue than after.
- **Register "LapSnap" as an operating name** for Dealer Gear Inc. (Ontario business name registration). Check and consider registering the **LapSnap trademark** (CIPO) and domain.
- **Stripe:** Dealer Gear Inc. already has a Stripe account with existing revenue. **Create a separate Stripe account for LapSnap** under the same company (Stripe supports multiple accounts per business) rather than enabling Connect on the existing one. This keeps disputes, Connect platform review, payout holds, and Radar rules isolated from Dealer Gear's existing revenue; uses `LAPSNAP` as the statement descriptor; and keeps LapSnap's revenue history separate for reporting and any future sale. If a separate corporation is created later, LapSnap will need a Stripe account under that entity.
- AWS and HST registration under Dealer Gear Inc. (or the new corporation, if created), with LapSnap as the customer-facing name. Use a **separate AWS account** for LapSnap too (AWS Organizations).
- Commercial-safe licences only (no AGPL; keep a dependency licence report in CI).
- Privacy compliance documented (no face biometrics, retention policy, opt-out records).
- Clean photographer terms: photographers own their photos and grant LapSnap a licence to sell and display them, transferable to a successor company.
- Clean financials: separate business bank account, Stripe as the source of revenue records.

