# Card List Compare

Compare two MTG deck lists side-by-side and generate detailed changelogs showing cards added, removed, quantity changes, and printing swaps. Import from supported deck sites or paste a text list. Track Archidekt decks with snapshot history, paper-deck baselines, analytics, and proxy image exports.

CLC generates Silhouette v6 PDFs from standalone print lists, full deck snapshots or version differences, with all front images printed first and labeled double-faced sheets saved for optional back printing later. Authorized household users can queue finished PDFs through the [native Mac companion](companion/mac/README.md), which uses the installed Epson driver and verified local settings. Collection and purchase management belong to the optional ManaSync companion; CLC has no native collection feature. See [Home printing workflow](docs/PRINT_WORKFLOW.md).

## Find your way around

The desktop sidebar and phone bottom bar share three destinations: **Compare**, **Decks**,
and **Print**. **More** on phones contains Connections, Account settings, Guide and
Administration for administrators. Dark and light themes use the same organization.

| Area | What it is for |
| --- | --- |
| Compare | Load Before/After lists, inspect changes and print or export the captured comparison. Saved-version loading is read-only; save a new version through one explicit action. |
| Decks | Browse tracked decks or add untracked decks, a pasted list or a deck link. Each deck has Cards, Changes, Print and Settings. |
| Cards | Browse exact artwork, lists and deck insights; advanced exports stay in Export menus. |
| Changes | Compare saved versions, check source status and review provider updates or ManaSync proposals that need a decision. |
| Print → Print a card list | Prepare an ad-hoc or comparison list. Prepare holds selection/artwork review; Batches holds that account's standalone batch history. |
| Deck → Print | Prepare snapshot/delta jobs and inspect that deck's batches. |
| Print → Printer | Follow all batch statuses (all users for admins), check the Mac, select saved backs, handle paper reloads, cancel jobs and manage printer alerts/settings. |
| Connections | Connect ManaSync ownership to CLC; optionally authorize CLC decks in ManaSync separately. |
| Account settings | Profile/email, security, personal invitations and account deletion. |
| Administration | Overview, Users, All invitations, App settings, Shared links, Audit log and System maintenance. |
| Guide | Task-based instructions with direct topic links; reference formats remain available. |

“Generate & print” creates real PDF jobs. “Record a manual print” records usable copies for
ManaSync and does not generate PDFs or send anything to a printer. Printing or recording
copies never automatically advances the deck's assembled-paper marker.

[UI organization and verification](docs/UI_REDESIGN_INVENTORY.md) records the current
capability map and browser checks. [Operations](docs/OPERATIONS.md) records the actual
household deployment, separately from what the source implements.

## Supported Architectures

The Docker publication workflow builds `linux/amd64` (Intel/AMD) and `linux/arm64`
(Apple Silicon/ARM64) under the same GHCR image reference. Docker selects its host platform.
A branch push is not a published release: confirm the matching main/tag workflow completed
successfully and inspect the registry manifest before switching an existing installation.

## Application Setup

Access the web UI at `http://<your-ip>:8080`.

On a fresh installation, register the first account, restart the backend/container once, then reload the page or sign in again to receive admin access. The startup migration promotes user ID 1. Registration can be set to open, invite-only, or closed from the admin panel. In invite mode, existing users with invite permission can generate invite codes for new users.

To enable password reset, email verification, and deck/price email alerts, configure the SMTP environment variables below. Use the app's reachable public URL for `APP_URL` so emailed links open correctly on other devices.

## Usage

### Docker Compose and Portainer

[`docker-compose.yml`](docker-compose.yml) is the deployment source of truth. It uses
`ghcr.io/cruv/card-list-compare:latest`; it does not build or depend on a Mac-local image.
CI publishes from `main` after verification. An approved version tag also publishes semver
images. Set `CLC_IMAGE` to the verified full `sha-<commit>` tag or registry digest when
selecting an exact published build. Pull requests build both architectures without publishing.

For a **new installation**, clone the repository, copy [`.env.example`](.env.example) to a
private `.env` and set a strong `JWT_SECRET` generated with `openssl rand -hex 32`. Set the
other runtime values you need, then create the data directory explicitly:

```bash
mkdir -p ./data
docker compose config --quiet
docker compose pull card-list-compare
docker compose up -d --no-build card-list-compare
```

For an **existing installation**, first preserve its original absolute data path, credentials,
Compose project, container name, port and timezone. Set `CLC_DATA_DIR` and
`CLC_CONTAINER_NAME` to those existing values; keep the same project/stack name. Preserve
an existing external network with `CLC_NETWORK_NAME` and `CLC_NETWORK_EXTERNAL=true`. The bind
mount refuses to create a missing host directory so a typo cannot silently initialize an
empty database. Do not run the new-installation commands to adopt existing household data.
See [the registry cutover and preservation procedure](docs/OPERATIONS.md#repository-deployment-and-registry-cutover).

In Portainer, use the repository's `docker-compose.yml` as the Git stack definition and
supply private environment values through the existing stack's environment settings. Use
an absolute `CLC_DATA_DIR` on the Docker endpoint; a relative path under Portainer's Git
checkout is not the existing data location. Do not create a second stack against the same
data. An existing editor-managed stack needs a deliberate source cutover; copying a file
into this repository does not change its saved definition or its running container.
[Portainer documents Git stack definitions and runtime environment variables](https://docs.portainer.io/user/docker/stacks/add).

Keep `.env` and exported stack variables private. `docker compose config --quiet` validates
without printing resolved credentials. Update deliberately after checking physical work:
the repository excludes this service from Watchtower and allows 30 seconds for shutdown.
The same published image works with the native Mac print companion; preserve the existing
matching `PRINT_STATION_TOKEN`. Building source locally remains a developer operation using
`docker build` and a disposable image/data directory, separate from production deployment.

The image includes a background Silhouette Card Maker runtime. On startup it checks the
latest upstream main and keeps a validated installation, dependencies and wheel cache in
`./data/silhouette-card-maker/`. If an update fails, it retains its last compatible version.
Without a usable cache on an offline first boot, the web app remains available and PDF
generation stays unavailable. Set `PRINT_ENABLED=false` to disable runtime preparation.
Allow at least 2 GiB of memory for 600 PPI sheet generation. Open **Print → Print a card list** for an ad-hoc batch or use the Print tab in a tracked deck; see [operations](docs/OPERATIONS.md#silhouette-runtime).

### docker cli

Export `JWT_SECRET` in your shell with a strong, stable value before running this command. Docker CLI does not automatically read Compose's `.env` file; keep the same secret when recreating the container. Create `./data` only for a new installation; use the original absolute mount path for an existing one. Compose is recommended for preserving optional printing, bridge and email settings.

```bash
docker run -d \
  --name=card-list-compare \
  -e PUID=1000 \
  -e PGID=1000 \
  -e JWT_SECRET \
  -e DB_PATH=/app/data/cardlistcompare.db \
  -e TZ=America/New_York \
  --mount type=bind,src="$(pwd)/data",dst=/app/data \
  -p 8080:80 \
  --restart unless-stopped \
  ghcr.io/cruv/card-list-compare:latest
```

## Parameters

Container configuration is done through environment variables and volume mappings passed at runtime.

### Ports

| Parameter | Function |
|:---:|---|
| `80` | Web UI and API |

### Environment Variables

| Env | Required | Default | Function |
|:---:|:---:|:---:|---|
| `CLC_IMAGE` | No | `ghcr.io/cruv/card-list-compare:latest` | Compose-only image reference; use a verified registry SHA tag/digest for an exact build |
| `CLC_DATA_DIR` | No | `./data` | Compose-only existing host bind directory; use the original absolute path in Portainer |
| `CLC_CONTAINER_NAME` | No | `card-list-compare` | Compose-only container name; retain the existing name during adoption |
| `CLC_PORT` | No | `8080` | Compose-only published host port; set `APP_URL` to the reachable public address |
| `CLC_NETWORK_NAME` | No | `<project>_default` | Compose-only default network name; retain an existing shared network |
| `CLC_NETWORK_EXTERNAL` | No | `false` | Set `true` when reusing a network owned outside this service definition |
| `PUID` | No | `1000` | User ID for file permissions |
| `PGID` | No | `1000` | Group ID for file permissions |
| `JWT_SECRET` | **Yes, in production** | None | Strong, stable secret for signing auth tokens (at least 16 characters; use 32 random bytes). Generate with `openssl rand -hex 32`. Weak values are rejected in every environment. |
| `DB_PATH` | No | `/app/data/cardlistcompare.db` | Path to SQLite database file |
| `PRINT_ENABLED` | No | `true` | Prepare/update the cached PDF runtime at startup |
| `PRINT_STATION_TOKEN` | For physical printing | None | Separate random station credential, at least 32 characters; blank disables queue requests |
| `PRINT_ALLOWED_USER_IDS` | No | Administrators only | Comma-separated user IDs allowed to queue physical printing |
| `PRINT_STORAGE_MAX_MB` | No | `10240` | Retained print-job storage quota in MiB |
| `SMTP_HOST` | No | &mdash; | SMTP server for password reset, verification, and deck/price alerts |
| `SMTP_PORT` | No | `587` | SMTP port |
| `SMTP_USER` | No | &mdash; | SMTP username |
| `SMTP_PASS` | No | &mdash; | SMTP password or app-specific password |
| `SMTP_FROM` | No | `noreply@cardlistcompare.local` | From address for outgoing emails; configure a valid sender for your mail service |
| `TZ` | No | `UTC`; Compose: `America/New_York` | Container timezone ([tz database name](https://en.wikipedia.org/wiki/List_of_tz_database_time_zones)), e.g. `America/New_York` |
| `APP_URL` | No | `http://localhost:8080` | Public URL of the app (used in email links) |
| `IMAGE_CACHE_DIR` | No | Beside `DB_PATH`, under `image-cache/` | Persistent Scryfall image cache directory |
| `DOWNLOADS_DIR` | No | Beside `DB_PATH`, under `downloads/` | Temporary generated image ZIP directory |

> Email requires `SMTP_HOST`, `SMTP_USER`, and `SMTP_PASS`. Without them, deck comparison, tracking, image downloads, and Discord webhook notifications still work, but password reset, verification, and email alerts are unavailable. Deck/price email alerts also require a verified address and enabled deck notifications.

### Volume Mappings

| Volume | Function |
|:---:|---|
| `/app/data` | Database, persisted keys, print plans/PDFs, ManaSync artwork, generator runtime, caches and generated ZIPs. Preserve the whole bind directory across updates. |

## User / Group Identifiers

When using volumes, permissions issues can occur between the host OS and the container. We avoid this issue by allowing you to specify the user `PUID` and group `PGID`.

Ensure any volume directories on the host are owned by the same user you specify:

```bash
mkdir -p ./data && chown 1000:1000 ./data
```

## Updating

First confirm the selected source commit has passed CI and its GHCR image supports your
platform. Preserve the original stack environment and data mount, check that physical work
is idle, and take the backup described in [Operations](docs/OPERATIONS.md#repository-deployment-and-registry-cutover).
A code rollback must not overwrite newer database changes.

```bash
# Use the existing project, Compose file and private runtime variables.
docker compose config --quiet
docker compose pull card-list-compare
docker compose up -d --no-deps --no-build card-list-compare
```

Keep the previous working image until verification and any needed rollback are complete.
Git commits, registry publication, Portainer's saved stack and household activation are
separate states; a feature-branch push alone does not update `latest` or the running app.

## Backing Up

The SQLite database is stored in your mounted `./data/` directory. Back it up with:

```bash
mkdir -p ./backups
cp ./data/cardlistcompare.db ./backups/cardlistcompare-$(date +%Y%m%d).db
```

Admins can also download a database backup directly from the admin dashboard.

The server rewrites the database atomically (temporary file, fsync, rename), so copying the live database is safe on the supported local filesystem. A `.bak` recovery copy is refreshed at startup and graceful shutdown. Keep independent backups; `.bak` is not a versioned backup history. For restoration and integrity checks, see [Operations](docs/OPERATIONS.md).

## Features

### Deck Comparison

- **Side-by-side diff** &mdash; paste, upload, or import two deck lists and instantly see cards added, removed, quantity changes, and printing swaps
- **Multi-format parser** &mdash; Arena/MTGO exports, CSV, plain text, `SB:` prefix notation, with set codes `(M10)`, collector numbers `[227]`, and foil `*F*` or trailing `F` markers
- **URL import** &mdash; pull decks from Archidekt, Moxfield, DeckCheck, TappedOut, Deckstats, MTGGoldfish, and TCGPlayer links with metadata coverage feedback (subject to source availability and access restrictions). DeckCheck supports public builder, deckview and deck links
- **Card type grouping** &mdash; changelogs grouped by Creature, Instant, Sorcery, Artifact, Enchantment, Land, Planeswalker, Battle
- **Search & filter** &mdash; real-time card name filtering across all sections
- **Share links** &mdash; create a public link with an optional expiry. Open **Account settings → My comparison links** to change expiry or revoke links you created while signed in.
- **Keyboard shortcuts** &mdash; Ctrl+Enter to compare

### Household PDFs

- **Whole deck or changes** — choose exact snapshots, default to the paper baseline, include sideboards optionally, and review physical copy counts. Replacing changed printings starts off; excluding basic lands starts on.
- **Silhouette Card Maker v6** — actual upstream generation at 600 PPI, Letter, standard cards, 1 mm crop, three registration marks and seven cards per sheet.
- **Print from a comparison** — choose **Print cards** in comparison results, a deck’s Changes view or version history. Review new copies or the full After list using the exact compared versions, even if the input fields have since changed. Sign-in preserves the selection; an existing print draft is kept until you choose to replace it.
- **Standalone print lists** — open **Print → Print a card list**, name a batch, then paste cards, upload a list or import a supported URL. Prepare separates choosing cards from reviewing artwork; Batches keeps job history and recovery available. Your draft stays in this browser; prepared batches and PDFs stay in your account history. No tracked deck or snapshot is created.
- **Edit a print order** — remove cards you have on hand, restore them, or add extra cards and quantities. Review the updated artwork and sheet counts before generating.
- **Artwork review and picker** — use **Pick art** on as many cards as needed, then choose **Review updated list** once. For cards in the current version of a tracked deck, **Also save to this deck** includes the choice in one new deck version. Clear the checkbox for a batch-only choice. **Save art for home PDFs** in the MPC overlay supplies custom artwork for tracked decks.
- **Safe saved-art updates** — tracked-deck MPC choices use a server revision. If another tab or device saves first, CLC keeps your unsaved draft and asks you to review the conflict before replacing anything. You can use the saved choices or explicitly replace them with yours. Already-generated jobs keep their frozen artwork.
- **Archidekt printing choices** — URL imports and newly added tracked copies keep Archidekt’s exact Scryfall printing ID when available, including language variants with the same set and collector number. A refresh that cannot identify an included printing names the affected card and preserves the saved version. Check for updates or refresh all to apply Archidekt’s current printings and finishes to matching saved copies. Background checks adopt printing changes made on Archidekt while preserving other local artwork choices. Printing uses the selected snapshot or imported list. A later DeckCheck or plain-text import can carry forward earlier printing metadata and resolve new cards through Scryfall.
- **Filter and buy** — search and sort the reviewed artwork, filter by single/double-sided cards or ManaSync ownership, and copy or open a Mana Pool buy list of visible missing originals. Filters do not change the print order; incoming or owned originals are never added to the missing-card buy list.
- **Complete batches** — new mixed batches print sheets with double-sided cards first and fill open slots with single-sided fronts. Each numbered packet has one front page marked **REFEED FOR BACK** and a second page with only the matching reverse faces. Mixed batches require Mac companion 2.59.0 or newer for direct printing.
- **Crowned A4 Portrait 3×3** fits nine upright cards. Both portrait layouts align each card’s short edge with the paper’s short edge. Saved landscape batches retain their original PDFs, printer settings and cutting templates. [A4 templates and workflow](docs/PRINT_WORKFLOW.md#household-recipe)
- **Crowned A4 Portrait 3×2** puts six upright cards in the top two rows, leaving the bottom row free of cards. Download the six-position Silhouette cut paths and setup instructions in the [print workflow](docs/PRINT_WORKFLOW.md#crowned-a4-portrait-32).
- **Dahle 550 + 63×88 R3 Punch** fits nine cards in a manual-cut PDF on A4 or US Letter, with 1.5 mm bleed per edge, 91 mm strips and optional thin lime cut and alignment guides. [Dahle cutting guide](docs/DAHLE_A4_PUNCH.md)
- **Dahle foil color** adds Rainbow foil and Surge foil choices for front artwork in newly generated and regenerated PDFs. [Foil stock proof](docs/DAHLE_A4_PUNCH.md#foil-stock)
- **Dahle small white text** thickens small white text on dark areas of Scryfall images, for the cards you select or the whole batch. The review marks cards with unusually thin white text, and a tracked deck remembers your choices. [Small white text](docs/DAHLE_A4_PUNCH.md#small-white-text)
- **Durable jobs** — downloads, manifests, progress, errors, request deduplication, owner access, scoped station claims and submission reconciliation. Printer consolidates saved PDFs, waiting jobs and completed/failed/canceled history across decks and standalone lists. Admins see all users; others see their own, with explicit waiting-in-CLC versus Epson status and links to their exact batch. Owners and administrators can cancel whole batches or only unfinished backs. The Mac stops affected submissions and requires paper clearance when necessary.
- **Household queue** — administrators or explicitly allowed users can request printing. The Mac owns its Epson driver and verified local recipe; all ordinary and double-faced fronts finish before the job parks its backs. Other front jobs continue. Choose any saved packet later; the Mac reserves the printer before an explicit reload confirmation, then prints its backs and waits for confirmation that blank paper is restored.
- **Print → Printer** — authorized household users can see live Mac connection/health, recent events and active batches, pause new submissions, select saved back packets, confirm their reload and restore blank paper after printing or cancellation. The status shows its reason directly, distinguishing confirmed faults, unavailable status and informational reminders. Companion 2.53.3+ recognizes Epson's routine ink-tank reminder without presenting it as an empty-ink error. Administrators also see managed version controls when the station supports them.
- **Recover interrupted printing (2.57.0+)** — after fixing the printer, continue an exact retained pass or select the first unprinted sheet from the displayed physical order when the spooler canceled/stopped it. The Mac checks the original receipt and paper confirmation; remaining sheets use the same frozen PDF with a separate attempt receipt. Back-side recovery requires checking the matching fronts in CLC. New CLC passes use a positive, job-scoped CUPS timeout of 2,147,483,647 seconds (about 68 years) and `stop-printer`, preventing the default three-hour timeout without changing the global scheduler.

Companion **2.57.1** can verify the physical printer directly when an idle, accepting
Mac queue retains only a stale paper fault after its jobs are terminal. The device must
report idle, healthy status and match the queue's saved printer UUID. Active jobs, paused queues,
driver/storage faults and unknown device status still block this fallback. The check is
read-only; continuing an interrupted print still requires its exact recovery confirmation.

Companion **2.57.2** checks the local queue before polling health so macOS can wake its
idle print service. Unreadable status stays unknown and preserves saved submission and
completion receipts. Idle read failures stay in CLC; two consecutive failed checks of an
already-spooled pass may send a **Print status unavailable** monitoring alert with job/pass
details and an operator mention. Confirmed paper, ink and stopped-queue alerts still apply.

Defaults: 250 physical copies per job, 1 GiB per PDF, 24-hour retention from generation for ready/terminal artifacts and a 10 GiB retained-job quota. Active jobs and unfinished saved backs are protected from expiry, including across restarts and days of waiting; they still count against the storage quota. Reviewed print lists can check ManaSync ownership and open missing originals in Mana Pool. Drying, lamination and cutting tracking remain outside CLC.

Selected-packet flip, paper-clearance and reported printer-error alerts use a Mac notification and Glass sound by default, with optional Discord delivery
connected through the administrator's **Print → Printer → Discord printer alerts** controls.
Companion **2.56.0+** posts a channel message when a new batch joins CLC's queue, including
its label, requester, card count and queue time, with no mentions. This works while another
batch is printing or the station is paused; it confirms CLC queue acceptance, not an Epson
submission. PDF-only generation and later back-packet requests do not announce a new job.
Companion **2.54.0+** also sends a Discord completion message naming the whole job after all
required print passes finish in the Mac spooler. Companion **2.55.0+** also announces fronts finished with backs saved for later, without a personal mention. Only newly completed jobs are announced;
existing completed history is not replayed. Completion describes the spooler result, not
approval of the physical cards. Completion and test messages never mention a user directly.
The optional Discord user ID is used only when help is needed, such as a paper flip or printer error.
Save a channel webhook and optional user ID, wait for the Mac acknowledgement, then send a
test. The same panel can disconnect it. Discord messages come from **Proxy Balboa**.
Companion **2.57.3** native print webhooks choose a short sourced Rocky film excerpt,
with movie/speaker attribution, between the factual headline and exact job/error/flip
details. Pools match readiness, success or setbacks; monitoring keeps its explicit
unknown-status wording. Selection can vary by batch but stays stable for the same event.
Mentions and duplicate suppression
are unchanged. Deck/price alerts and slash replies keep their existing wording; deck and
price alerts retain exact changes/totals and deck links. See [notification voice](docs/NOTIFICATION_VOICE.md). Printer-error alerts require companion 2.53.0 or newer and use persisted per-episode duplicate suppression. Dismissing an alert never resumes printing; the waiting
packet stays visible in **Print → Printer**, including while paused. Unselected saved backs never hold the front queue. Once a back packet is selected, its reload and blank-paper confirmation do hold new front submissions. Earlier PDFs remain
unchanged and may contain several DFC sheets without a job label: preview all pages and
match the exact waiting packet before reloading. See the [packet sequence and alerts](docs/PRINT_WORKFLOW.md#double-faced-packets-and-flip-alerts).

From **2.57.0**, administrators can also open **Print → Printer → Discord printer commands**
to connect a Discord application. The existing channel webhook sends notifications;
incoming `/proxy status` and `/proxy continue batch:FULL-UUID` commands require the
application's public key, server/channel/operator IDs and signed HTTPS interactions
endpoint. A bot token is used once to register commands and then discarded. Only the
configured operator in that server/channel can act, through the linked active CLC admin.
For canceled fronts, add `sheet:N`, where N is the first unprinted position in the physical
order shown by `/proxy status`, not necessarily the PDF page number. Continue confirms
the issue is fixed and correct paper is loaded. Backs require the explicit paper check in
CLC. Replies are private and disable all mentions. See [recovery and Discord setup](docs/PRINT_WORKFLOW.md#recovering-after-paper-or-printer-errors).

Install the [Mac companion](companion/mac/README.md) on the printer host separately from
Docker. It uses Python 3.9+ and native CUPS commands, with a scoped token file and local
SQLite receipts. The managed installer bundles Python and starts the service at login;
it does not depend on a Git checkout or system Python. It explicitly prints landscape
Letter at actual size. Its dry run prints
nothing; normal operation requires a configured Epson
queue and accepted color/geometry proof. DFC backs remain blocked until manual reload and
resume. The login service runs while this Mac user is logged in; sleeping Macs leave jobs queued.
Open **Print → Printer** in CLC for daily operation, including administrator-controlled
updates and rollback from verified packages. Version changes require an idle ledger and
leave printing paused. A disconnected or stale station is shown
offline and its controls are disabled. Source checkouts report their version but do not
support managed package updates. Neither the dashboard nor remote controls can enable
physical-proof flags or change Epson driver options.

For physical testing through the normal interface, the Mac can explicitly enable
`allow_unverified_printing` in its private configuration. Printer then shows
**Test printing enabled** while unfinished proof indicators remain unverified. Queued
jobs may print with this setting; pauses, paper-reload confirmation, hash checks and
duplicate-submission protection still apply. The default is off, and CLC cannot turn it on
remotely. Disable it after the physical checks are complete and their results are recorded.

For the household's permanent Mac stack and companion installation status, see the
[dated deployment checkpoint](docs/OPERATIONS.md#household-print-jobs).

### Printing Metadata

- **Printing metadata** &mdash; import and export set codes, collector numbers (including promos like `136p`, `DDO-20`), and foil markers
- **Cross-source carry-forward** &mdash; comparing an Archidekt snapshot against a DeckCheck/plain text import? The export inherits printing metadata from the richer source automatically
- **Multi-printing support** &mdash; preserve separate quantities by card name, set, collector number, and foil status, including identical collector numbers from different sets
- **Double-faced card matching** &mdash; reconcile full DFC names and front-face names, including comparisons where only one side has printing metadata
- **Server-side enrichment** &mdash; plain text deck imports are enriched with printing metadata via Scryfall, with carry-forward from previous snapshots
- **Printing badges** &mdash; set code, collector number, and foil indicator displayed inline on card entries

Set changes with the same collector number and foil-only changes are included in the comparison. Exact printing lookups do not silently substitute generic artwork or prices when that printing is unavailable. The Print tab uses a dedicated physical-copy plan that aggregates included zones, ignores finish-only swaps, and lets you keep or replace changed printings.

### Deck Library

Commander artwork leads the library and deck headers. Cards offers a card gallery or compact list, name search, and full-size artwork previews; analytics, exports and ownership remain available in expandable tool sections.

- **Add decks** &mdash; see untracked decks from configured accounts, paste a manual list, or track an Archidekt/Moxfield/DeckCheck link directly. Other supported links import a saved manual list once. Failed provider fetches retain their tracked source for retry; repeated import requests recover the same deck.
- **Deck tracker** &mdash; track provider decks with automatic version history
- **Deck pages** &mdash; full-page view per deck with Cards, Changes, Print and Settings
- **Grid layout** &mdash; deck cards in a responsive grid showing name, commander, price, tags, and last updated date
- **Interactive timeline** &mdash; one version history with a Cards/Changes inspector for each saved point
- **Snapshot comparison** &mdash; compare any two versions in Changes using captured source and target IDs
- **Paper tracking** &mdash; mark a snapshot as your physical deck, compare paper version vs latest digital changes
- **Deck overlap matrix** &mdash; see how many cards are shared across all your decks
- **Tags & organization** &mdash; user-defined tags, deck notes, pinning, and filter-by-tag
- **Collapsible owner groups** &mdash; decks grouped by Archidekt username with search filtering
- **Snapshot management** &mdash; restore an older list as a new latest version, protect important snapshots from pruning, and configure snapshot limits
- **Auto-refresh** &mdash; configure per-deck Archidekt refresh intervals of 6h, 12h, 24h, 48h, or one week; due decks are processed on the server's scheduler cycle
- **Change notifications** &mdash; optional verified-email and Discord webhook alerts, with notification history in the library
- **Source updates** &mdash; Archidekt card additions, removals, quantities and sections update the latest version automatically. An artwork-only change can also create a new version. Moxfield and DeckCheck can require review before a changed list advances the deck.
- **Deck sharing** &mdash; generate public share links for tracked decks with snapshot comparison

### Optional ManaSync integration

ManaSync owns collection holdings, purchases, proxies, and physical locations. Open **Connections** to connect to [manasync.net](https://manasync.net), which is prefilled. In ManaSync, choose **More → Integration access → Personal app tokens**, create the default CLC token, and paste it once into CLC. CLC verifies the account before saving and provides **Check connection** for saved credentials. **Using another ManaSync server?** accepts a custom HTTP(S) domain, port or reverse-proxy path. One original in any printing covers unlimited proxy copies across all decks; incoming originals are identified and prevent duplicate buying. Shopping suggests one original per missing card, without changing print quantities. Prepared native batches automatically appear in **ManaSync → Proxy binder → Pending prints** with their exact front/back artwork. Confirm usable quantities or dismiss failed copies in ManaSync or CLC's **Confirm usable copies** panel; both apps share the result. Pending copies remain separate from available inventory. CLC also exposes scoped deck reads, optional manual deck creation, and a proposal inbox for reviewing ManaSync edits. Proposal drafts survive refreshes, and uncertain decisions retain their original requests for recovery. Canonical Archidekt, Moxfield, and DeckCheck links let ManaSync reuse an existing source deck without replacing its list or creating another copy. With the explicit creation grant, new TapTogether provider URLs can start native CLC tracking automatically. Per-deck status explains unavailable lists and unsupported printing identities, including etched finishes and collector numbers outside the deck-text grammar. CLC retains the last saved snapshot and paper marker in these cases.

Collection access and deck access are separate directions. The optional **Let ManaSync use your CLC decks** section creates a CLC token to paste into ManaSync’s **More → Connected apps**. Deck reads are the default; proposals and immediate deck creation remain explicit grants. A CLC deck token cannot substitute for the ManaSync collection token.

ManaSync is available in [dennysparking/manasync](https://github.com/dennysparking/manasync).
Use CLC `main` with the ManaSync verification checkout described in the
[paired setup](docs/MANASYNC_BRIDGE.md#source-checkouts-and-paired-verification).
Set `CLC_SOURCE_PATH` to the separate CLC checkout for ManaSync's harness and Compose build.
The [verification record](docs/MANASYNC_REVIEW.md) lists the historical tested revisions.
The v2.48.1 follow-up aligns large deck-creation/proposal text and transport limits and rejects unsupported
etched transfers visibly while preserving ManaSync's local decks, drafts and exports.

See [connection, source selection and print reporting setup](docs/MANASYNC_BRIDGE.md),
[deck API and proposal review](docs/MANASYNC_PROPOSALS.md), and the dated
[integration verification record](docs/MANASYNC_REVIEW.md). The native CLC collection
feature stays retired; existing legacy rows remain in backups with no automatic migration.

### Deck Analytics

- **Price checking** &mdash; fetch current Scryfall prices with a per-card breakdown and the ten most expensive cards. An incomplete lookup keeps the last complete totals and skips price alerts.
- **Budget prices** &mdash; cheapest printing totals alongside selected printing totals, with savings calculation
- **Price history** &mdash; smooth SVG chart showing deck value over time across snapshots
- **Price alerts** &mdash; set a dollar-change threshold for specific or cheapest printings; notify when value moves that far from the alert baseline, through configured email/Discord channels
- **Power level** &mdash; heuristic estimate (1&ndash;10 scale) based on fast mana, tutors, combo enablers, and mana curve
- **Mana curve** &mdash; CMC distribution visualization and comparison between snapshots
- **Color distribution** &mdash; color identity breakdown with official Scryfall mana symbols
- **Card type breakdown** &mdash; summary of creature, spell, land, and artifact counts

### Proxy Image Preparation

- **MPC Autofill integration** &mdash; search the MPC Autofill database for proxy-quality art for every card in your deck
- **Per-card art overrides** &mdash; browse and select alternative artwork; overrides persist per deck and sync to server
- **Advanced filters** &mdash; DPI range, language, source priority, tag includes/excludes, fuzzy search toggle
- **Cardstock selection** &mdash; Standard Smooth, Superior Smooth, Smooth, Linen, Plastic
- **XML & ZIP export** &mdash; download XML for the MPC Autofill desktop tool, or download a ZIP of matched card images
- **Scryfall image downloads** &mdash; queue a ZIP containing every requested physical copy and required face; missing cards, missing faces, or failed image downloads prevent completion and identify what failed
- **Image progress** &mdash; counts image files consistently, including repeated copies and both DFC faces; cached images count toward the same total
- **DFC image retrieval** &mdash; paired Scryfall front/back files share a copy number; household PDFs preserve the corresponding page/slot pairing

These exports prepare assets for the next printing step. Scryfall ZIPs created before completeness checks must be regenerated. MPC ZIPs still contain unique selected images rather than one image per physical copy and may be partial when an image source fails; MPC XML/ZIP exports still need an explicit copy-and-face adapter. For household printing, use **Print → Print a card list** or a deck’s Print tab: both generate validated Silhouette PDFs and expose the native Mac station queue. Local Epson driver/color settings still require a physical proof. See [Home printing workflow](docs/PRINT_WORKFLOW.md).

### Card Display

- **Card image tooltips** &mdash; hover any card name to see the Scryfall image (exact printing artwork when metadata is available)
- **Official mana symbols** &mdash; inline Scryfall SVG mana symbols with idle-priority prefetching
- **Printing badges** &mdash; set code, collector number, and foil marker shown after card names

### Export Formats

- **Archidekt text** &mdash; native Archidekt format with full printing metadata and commander tags
- **Reddit markdown** &mdash; formatted for Reddit posts
- **MPCFill** &mdash; for MakePlayingCards proxy printing
- **Plain text changelog** &mdash; human-readable diff summary
- **JSON** &mdash; structured diff data
- **Full deck text** &mdash; raw deck list from any snapshot
- **Tabletop Simulator** &mdash; TTS JSON import as one deck, ordered commanders, mainboard, then sideboard, with Scryfall images

### Card Recommendations

- **Staple suggestions** &mdash; category-based recommendations: Ramp, Card Draw, Removal, Board Wipe, Protection, Lands, Recursion
- **Color-aware** &mdash; suggestions filtered by deck color identity
- **Commander badges** &mdash; locally maintained lists flag banned cards with a red "BANNED" badge and Game Changers with a gold badge; these are not a live rules or EDHREC feed
- **Search & filter** &mdash; search within suggestions, filter by category

### User Accounts & Security

- **Three registration modes** &mdash; open, invite-only, or closed
- **Invite code system** &mdash; users with invite permission can generate codes with configurable max uses; existing expiry is enforced, but the UI does not configure expiry
- **Email verification** &mdash; verify email addresses for password reset eligibility
- **Password complexity enforcement** &mdash; shared validation with live client-side feedback
- **Session management** &mdash; 7-day JWT tokens, automatic invalidation on password change
- **Brute-force protection** &mdash; account lockout after 5 failed login attempts (15-minute cooldown)
- **Security headers** &mdash; helmet with Content-Security-Policy, strict referrer policy

### Admin Panel

- **Dashboard** &mdash; user stats, active users, server health (uptime, memory), recent audit log
- **User management** &mdash; search, sort, paginate users; suspend/unsuspend, promote/demote, force-logout, reset passwords, unlock locked accounts
- **Audit log** &mdash; all admin actions logged with timestamps, filterable by action type
- **Registration settings** &mdash; toggle between open/invite/closed, configure snapshot limits
- **Invite management** &mdash; view all invite codes across users, grant/revoke invite permissions
- **Share moderation** &mdash; view and manage shared comparison links
- **Maintenance tools** &mdash; database backup download, expired token cleanup, audit log cleanup, emergency lockdown, user CSV export

### General

- **In-app guide** &mdash; comprehensive how-to documentation, feature walkthrough, and FAQ accessible to all users
- **Dark / light mode** &mdash; theme toggle with localStorage persistence
- **Mobile friendly** &mdash; responsive layout, touch-aware tooltips, installable as PWA on HTTPS or localhost; network access is required for API features
- **Offline shell** &mdash; after successful online preparation, Compare and Guide can reopen without a connection. API responses, saved deck data and inventory are not cached for offline use. A temporary connection failure preserves the saved login credential and print draft; private pages still require a successful server check.
- **Performance** &mdash; client and server-side Scryfall caching, batched database queries, mana symbol prefetching

## Building from Source

Use Node 22+ and clone the repository:

```bash
git clone --branch main https://github.com/Cruv/card-list-compare.git
cd card-list-compare
```

[CONTRIBUTING — Setup and commands](CONTRIBUTING.md#setup-and-commands) owns dependency
installation, the two development servers, environment loading and first-admin setup.
The frontend opens at `http://localhost:5173`, with API requests proxied to Express on :3001.

### Running Tests

Use the [command reference](CONTRIBUTING.md#setup-and-commands) and
[risk-based verification procedure](CONTRIBUTING.md#verification-proportional-to-risk).
JavaScript tests, fake-printer companion tests, PDF-worker tests and browser proof cover
different surfaces; documentation-only work does not require all of them.

### Building the Docker Image

Build a local image without starting services:

```bash
docker build -t card-list-compare-local .
```

Running production still requires a strong `JWT_SECRET` and durable data. Follow
[Operations](docs/OPERATIONS.md) for authorized activation and rollback, or
[Contributing](CONTRIBUTING.md#verification-proportional-to-risk) for an isolated smoke check.

## Architecture

```
src/
  components/    # React UI components
  components/admin/  # Admin panel sections
  context/       # Auth, theme, and settings providers
  lib/           # Parser, differ, exports, API client, Scryfall, card identity
server/
  routes/        # Auth, decks, snapshots, shares, admin, MPC Autofill
  middleware/     # Rate limiting, validation, auth, security
  lib/           # Enrichment, prices, notifications, image cache/download queue, auth helpers
  db.js          # sql.js migrations and atomic persistence
nginx.conf       # Production reverse proxy config
Dockerfile       # Multi-stage build
docker-compose.yml
```

| Layer | Tech |
|:---:|---|
| Frontend | React 19, Vite 7, CSS variables |
| Backend | Express 5, Node 22 |
| Database | SQLite via sql.js |
| Auth | JWT + bcryptjs, helmet, Nodemailer |
| APIs / imports | Scryfall, MPC Autofill, Archidekt, Moxfield, DeckCheck, TappedOut, Deckstats, MTGGoldfish, TCGPlayer |
| Deployment | Docker (Alpine + nginx + Node) |

### API Rate Limits

| Endpoint Group | Limit |
|:---:|---|
| Auth (login/register) | 10 requests / 15 minutes |
| General API | 120 requests / minute |
| Authenticated Archidekt browse/refresh routes | 10 requests / minute |
| MPC search, alternates, XML, and image download | 15 requests / minute |
| Share creation | 10 requests / minute |

These Express limits are per IP. Production's nginx import proxies bypass Express and remain subject to the upstream providers' limits. The background Scryfall image queue accepts at most two pending jobs per user and twenty overall, processes one at a time, and expires completed ZIPs after 24 hours. Each image job allows up to 1,000 physical copies, 20 MiB per source image and 256 MiB of unique image buffers; oversized inputs fail without publishing a partial ZIP.

## Project Documentation

- [Contributing: canonical development/release procedure](CONTRIBUTING.md) and [agent entrypoint](AGENTS.md)
- [Current work checkpoint](docs/CURRENT_WORK.md); [Claude adapter](CLAUDE.md) routes to the same instructions
- [Decisions](docs/DECISIONS.md), [invariants](docs/INVARIANTS.md), and [deck text format](docs/DECK_TEXT_FORMAT.md)
- [Operations](docs/OPERATIONS.md) and [security](SECURITY.md)
- [Roadmap](docs/ROADMAP.md), [home printing workflow](docs/PRINT_WORKFLOW.md), and [ManaSync integration context](docs/MANASYNC_INTEGRATION.md)

## License

MIT
