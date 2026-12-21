# Native Mac print station

This companion polls CLC for explicitly queued print jobs and submits their verified PDFs
to one locally configured Epson CUPS queue. It runs outside Docker, uses Python 3.9+ and
macOS's native `lp`, `lpstat`, and `ipptool`, and needs no Python packages.
The managed installer bundles its own Python runtime; it does not require a Git checkout
or a separately installed Python. Source-based operation remains available for development.
Installing or running this code does not install an Epson driver or reproduce an Adobe
print preset. Physical printing requires `recipe_verified` or the explicit local test mode
described below.

CLC generates the PDFs with Silhouette Card Maker. The companion keeps the server's card
copies, 600 PPI, 1 mm crop, Letter v6 layout, skipped slot and registration geometry intact.
It submits one copy in landscape at actual size, with automatic duplex disabled. In the
deferred-backs workflow, all fronts finish before any backs can be selected. For mixed
batches prepared by CLC 2.59.0+, companion 2.59.0+ prints sheets with double-sided cards
first and uses open slots for single-sided cards. Matching backs stay saved until someone
selects them later, while the station can run other batches. The local queue, media/color driver
options and page order are configured here; server data cannot supply executable paths,
printer destinations or CUPS options.

See the [household print recipe](../../docs/HOUSEHOLD_PRINT_RECIPE.md) for the working Windows
reference: Uinkit 200 gsm double-sided glossy Letter, ET-8550 rear paper feeder, Ultra
Premium Photo Paper Glossy, Best quality and printer-managed EPSON Vivid. The generated
DeviceRGB output is not an ICC-converted proof. The owner accepted the household Mac's
corrected companion sheet against Adobe on 2026-09-10. Keep its recorded settings fixed;
v6 cut geometry and manual duplex still need physical proof before enabling their flags.

## Install once, manage from CLC

Extract the `clc-print-station-macos-arm64.tar.gz` package on an Apple Silicon Mac, or the
`x86_64` package on an Intel Mac. Open **Install CLC Print Station.command** inside the
extracted `CLC-Print-Station` folder. The installer uses the included runtime, asks for the
CLC origin, installed Epson queue and hidden station token when no configuration exists,
and installs a user LaunchAgent. No administrator password is needed for this user service.
The Epson driver is a separate prerequisite. This package is not Developer-ID signed or
notarized; it does not remove macOS quarantine or bypass approval for downloaded software.

Printing starts **paused**. An existing private configuration is preserved, including its
driver options and proof flags. A new configuration leaves both proof flags off and requires
the actual local Epson recipe described below. The service can report setup health without
being able to print. Set the server's matching `PRINT_STATION_TOKEN` and household user grants
in the container configuration, then open **Print → Printer** in CLC for daily operation.

The default installation is:

| Location | Purpose |
| --- | --- |
| `~/.config/clc-print-station/config.json` and `station-token` | Private connection and print settings |
| `~/Library/Application Support/CLC Print Station/station.sqlite3` | Durable print and control receipts |
| `~/Library/Application Support/CLC Print Station/app/versions/` | Complete versioned code and Python runtimes |
| `app/current`, `app/previous` | Atomic current selection and retained rollback version |
| `~/Library/LaunchAgents/local.clc.print-station.plist` | Start at login and restart the stable launcher after failure |

The Mac must be awake and this user logged in. The downloaded installer folder may be moved
or removed after installation; the installed service uses its own copy. Keep configuration,
state and installed versions on the Mac's local disk, not an SMB share. Logs live beside the
ledger; at service startup, logs over 5 MiB rotate with three retained backups. The CLC page
shows bounded structured activity rather than exposing arbitrary local log files.

Administrators can **Check for updates**, install the displayed newer version, or roll back
to the retained version. Updates use published stable packages from the fixed
[`Cruv/card-list-compare` GitHub repository](https://github.com/Cruv/card-list-compare/releases).
App releases without companion assets are skipped. Network failure preserves the current
installation. The manager verifies GitHub asset digests, the release manifest, archive size,
contained paths/links and every bundled file, then runs a no-print runtime self-check before
selecting a version. This trusts the repository publisher over HTTPS; it is not an Apple
code-signing guarantee. CLC cannot choose a different publisher or send executable code.

An update requires the physical station to be idle and leaves it paused. Active prints,
uncertain outcomes, reserved reloads and paper-clearance waits block version changes.
Safely saved backs can remain in the ledger during an update, but they block rollback to
a companion older than 2.55.0 until finished or canceled. An explicitly abandoned/reconciled
terminal batch retains its receipt history without blocking future updates. Code/runtime
rollback preserves configuration, the token, PDFs and the ledger. The first installation
has no previous version to roll back to. No version change prints a test sheet automatically.
After a successful managed activation the installer keeps the current and previous
bundles. While the station is paused and idle, it may remove older bundles whose
files still match their manifests. Modified or unrecognized installations, running
code and incomplete newer upgrades are left alone. Cleanup failure leaves the
new selection in place.
An unresolved job containing a recovery attempt also blocks rollback below 2.57.0.
Unresolved centered Crowned A4 Landscape batches block rollback below 2.59.1.
Unresolved Crowned A4 Portrait 3×2 batches block rollback below 2.60.0. If that
preset is selected, switch the local configuration to a supported preset before rolling back.

For migration from a running checkout, pause it and unload its existing LaunchAgent first.
Move that old plist to a backup path before installing; a conflicting existing LaunchAgent
is rejected. Do not erase the print ledger to make installation succeed. To use a nondefault
existing configuration, invoke the extracted installer with `--config /absolute/config.json`.
`--no-launch` installs paused and writes the plist without loading the service.

## Build and publish packages

On a Mac, from the repository root, build a package for its native architecture:

```bash
python3 companion/mac/build_bundle.py --output /tmp/clc-station-package
```

The builder requires matching app/companion versions, downloads a pinned SHA-256-verified
Python standalone runtime into a local cache, includes its license notices and source
metadata, and refuses to overwrite an existing package output. It does not publish or print.
The pinned runtime is CPython 3.13.15 from the
[python-build-standalone 20260901 release](https://github.com/astral-sh/python-build-standalone/releases/tag/20260901).
Build archives and runtime caches stay outside Git.

The manually dispatched **Build Mac Print Station Packages** workflow tests/builds each
native architecture and assembles `clc-print-station-manifest.json`. Its default only
uploads CI artifacts. The optional draft upload requires an already-existing matching
`vX.Y.Z` draft release and does not create a tag or publish that draft. After explicit
release approval, publish the matching draft with both archives and the combined manifest;
only then can installed companions discover that release. Ordinary branch pushes do not
publish companion packages or silently update household Macs.

## Configure without printing

From the repository root:

```bash
mkdir -p "$HOME/.config/clc-print-station"
chmod 700 "$HOME/.config/clc-print-station"
cp companion/mac/config.example.json "$HOME/.config/clc-print-station/config.json"
chmod 600 "$HOME/.config/clc-print-station/config.json"
python3 companion/mac/clc_print_station.py set-token --file "$HOME/.config/clc-print-station/station-token"
```

The hidden prompt accepts the same scoped `PRINT_STATION_TOKEN` configured on the CLC
server. It is saved as a user-owned mode-600 file, never placed in command arguments or
logs. The station token serves the household station API, not ordinary account login.
Configuration and state must also belong to the current Mac user; state lives in a
mode-700 directory. Use HTTPS for a remote CLC server. Plain HTTP on a trusted LAN requires
an explicit `"allow_http": true` in local configuration; loopback HTTP is supported.

Edit `config.json` to set the reachable CLC origin and exact installed Epson queue. Find
destinations and their actual supported options with these read-only commands:

```bash
lpstat -h /private/var/run/cupsd -e
python3 companion/mac/clc_print_station.py doctor
```

`driver_options` is a local map of advertised option keywords to advertised values. Add the
actual media, quality, rear-feed and color-control choices offered by the full Epson Mac
driver. Their names vary by installed driver; this repository deliberately contains no
invented universal Epson option names. `doctor` reads the exact queue's root-owned local
driver definition and rejects unadvertised configured values. It checks queue availability
and tests read-only job reconciliation without waiting for network printer discovery.
It reports the chosen
recipe fingerprint and proof flags. A successful report is not a color or alignment proof.

When the station is idle, load matching stock in the rear feeder, set
`loaded_paper_size` to `"a4"` or `"letter"`, and restart the companion so it reports the
selection to CLC. Keep `approved_recipe_ids` and the captured Epson driver options as
saved. The companion sets CUPS media and the Epson page size for A4 from the batch and
uses the saved driver profile for Letter. The print review default is a separate browser
preference. Use the matching Cameo template for each batch.

New A4 batches use **Crowned A4 · Portrait 3×3** or **Crowned A4 · Portrait 3×2**.
Both align the cards’ short edges with the paper’s 210 mm edge.

For **Crowned A4 · Portrait 3×3**, set `crowned_a4_enabled` to `true`,
`loaded_paper_size` to `"a4"`, and `loaded_print_preset` to `"crowned-a4"`
after loading the stock and checking the station is idle. The recipe uses the Epson rear
feeder and Thick Paper and Envelopes with borderless expansion and automatic duplex off.
Use the original driver profile as the starting point for color. Record
`crowned_a4_recipe_verified` and `crowned_a4_duplex_verified` only after their
physical checks. Dry the front fully before manually reloading it. For Letter stock,
set `loaded_paper_size` to `"letter"` and remove `loaded_print_preset`.

For **Crowned A4 · Portrait 3×2**, deploy CLC 2.60.0 before upgrading the Mac companion.
Enable `crowned_a4_portrait_six_enabled` and select `loaded_paper_size: "a4"` and
`loaded_print_preset: "crowned-a4-portrait-six"` once the station is idle. Both passes
use portrait A4 at actual size with the standard rear paper feeder, Thick Paper and
Envelopes on, and Bidirectional Printing off. Record the separate
`crowned_a4_portrait_six_recipe_verified` and `crowned_a4_portrait_six_duplex_verified`
flags after checking the front layout and doing a one-sheet manual refeed test.
Use the matching Portrait 3×2 cutter file for these batches.

For **saved standard A4** batches, set `a4_enabled` to `true`, select
`loaded_paper_size: "a4"`, and remove `loaded_print_preset`. Record `a4_recipe_verified`
and `a4_duplex_verified` separately after verifying the front layout and front-to-back
alignment. CLC 2.58.0 or newer supports this station setting for saved jobs.

For **saved Crowned A4 · Landscape 2×4** batches, enable `crowned_a4_landscape_enabled` and select
`loaded_paper_size: "a4"` and `loaded_print_preset: "crowned-a4-landscape"` when the
station is ready to switch. Both passes use the standard rear paper feeder, actual
size, Thick Paper and Envelopes, and Bidirectional Printing off. Starting with
companion 2.59.1, centered Landscape batches use the A4 landscape print ticket.
Record `crowned_a4_landscape_centered_recipe_verified` and
`crowned_a4_landscape_centered_duplex_verified` after a front proof and a one-sheet
manual refeed test. Follow the verified flip direction for the batch's exact layout.
See the [matched Cameo template and workflow](../../docs/PRINT_WORKFLOW.md#crowned-a4-landscape-24).

Saved Landscape v1 batches use the same stock selection and their original portrait
print ticket and cutter setup. Feed the same marked short edge first on both passes.
Use the original `crowned_a4_landscape_recipe_verified` and
`crowned_a4_landscape_duplex_verified` flags. Completing a proof for one layout leaves
the other layout's proof settings as recorded.

For the household's installed **ET-8550 driver 13.45**, the
[driver-options example](epson-et8550-13.45-driver-options.example.json) captures the
advertised options saved by the native **CLC Uinkit 54lb - Fronts** preset. Copy its object
into `driver_options` and use the installed queue name `EPSON_ET_8550_Series`. This is an
unproved automation starting point, not a ready-to-run configuration: set the server/token
locally and retain both proof flags as false until their respective physical checks pass. The
[recorded Mac setup](../../docs/HOUSEHOLD_PRINT_RECIPE.md#mac-installation-and-saved-preset--2026-09-09)
explains the observed color/profile flags and Windows controls without verified equivalents.

On first use, macOS may request Local Network access separately for **EPSON Printer
(rastertoescpII)**, the actual print filter. Allow it locally. Permissions for Epson's
setup or supply-level helpers do not cover this filter. A queue can remain at **Looking
for printer** even when `doctor` and direct printer status queries succeed. Check
**System Settings → Privacy & Security → Local Network** and any pending permission
prompt before changing the queue or its color settings.
[Epson documents this filter-specific permission](https://epson.com/faq/SPT_SEQUOIA-NS~faq-0000b89-macos_15).

If granting permission leaves an existing job stuck, reconcile its status and the
printer's status before pausing/resuming that same job in Print Center. Do not submit a
second copy to test connectivity. The household's first test needed this resume after
permission was granted; the existing job then connected successfully.

The companion fixes `media=Letter`, `orientation-requested=4` (landscape), `sides=one-sided`,
`number-up=1`, `print-scaling=none`, `fit-to-page=false` and one copy per pass. Landscape must
be explicit: the native Mac command-line path can otherwise place a landscape PDF on a
portrait Letter sheet and clip its right edge. Do not add these reserved options or the
`landscape` alias to `driver_options`. The default ordinary output order is `reverse`, matching the supplied
Windows reference. The two DFC output-order settings are independent and remain unverified
defaults until the actual rear-feeder flip/reload sequence is tested. Never enable automatic
duplex or reverse pages in two different layers to compensate without checking the proof.

Only `household-letter-v6` is approved in the example. After verifying the actual-size,
color and cutting proof with the configured native rendering path, set
`"recipe_verified": true`. Enable `"duplex_verified": true` separately after checking DFC
back alignment, front/back page order, flip direction and rear-feeder stack capacity.
These flags require JSON booleans; quoted strings such as `"false"` are rejected.
Ordinary cards can run with the duplex proof disabled; a claimed DFC batch will wait.

### Printing physical test sheets through CLC

To test the workflow before its physical proofs are complete, the owner can explicitly set
`"allow_unverified_printing": true` in the private Mac configuration and restart the companion
to load it. This local option defaults to false and requires a JSON boolean. It allows queued
ordinary and DFC test jobs even when `recipe_verified` and `duplex_verified` remain false;
it does not change those flags or record a successful physical proof. The station reports
`testPrintingEnabled` separately so CLC can identify this mode.

Test mode still requires an enabled station, an authorized CLC job, the locally approved
recipe, valid PDFs, and working native printer settings. Every selected DFC back still waits for
the operator to flip and reload its matching printed sheet before explicitly confirming
the back pass, then clear the output and return blank paper afterward. Pause, cancellation,
durable submission receipts and recovery checks keep
their normal behavior. Changing this option does not change the recipe fingerprint or
erase print history. After testing, disable it to restore proof requirements, or record
each proof flag only after its physical result has been checked.

## Dry run and normal operation

After creating the private configuration above, this command uses a local example manifest
and displays the exact argument arrays. It
never contacts CLC, claims jobs, downloads PDFs or invokes the spooler. The example hashes
and PDF paths are placeholders, not downloadable artifacts.

```bash
python3 companion/mac/clc_print_station.py dry-run --manifest companion/mac/dry-run.example.json
```

After configuring verified printing or explicitly enabling local test mode, foreground operation is:

```bash
python3 companion/mac/clc_print_station.py run
```

`run --once` performs one real worker cycle and **may print** an authorized job. It is not
a dry run. Physical `run` requires macOS. The worker obtains an exclusive file lock so two
instances using the same state directory cannot submit simultaneously. Keep one household
station and retain its state directory across upgrades.

Local controls can run in a separate terminal:

```bash
python3 companion/mac/clc_print_station.py status
python3 companion/mac/clc_print_station.py pause
python3 companion/mac/clc_print_station.py unpause
python3 companion/mac/clc_print_station.py resume JOB_ID
```

`pause` stops new claims/submissions; existing CUPS jobs continue and are monitored. `resume`
is only accepted when the selected DFC front pass has completed and the station is awaiting
manual refeed. Match the exact waiting job and packet before using it. It records the
operator's explicit confirmation that the indicated paper has been flipped and reloaded.
The worker reports that confirmation to CLC before submitting the back page. Confirmation
does not override a pause. No other CLC batch can interleave during this wait. Independent applications
can still submit to the printer, so keep the queue dedicated during a DFC refeed.

This adds no drying, lamination, collection or cutting tracking, and never changes a deck's
paper-snapshot marker.

### Saved backs and DFC packet sequence (2.55.0+)

Each sheet with a double-sided card is a two-page PDF, named `double-faced-001.pdf`,
`double-faced-002.pdf`, and so on. New batches fit seven fronts on Letter, nine on Crowned
A4 Portrait 3×3 or six on Portrait 3×2. In new mixed batches, single-sided fronts fill any
open slots. Page 2 prints the backs of the double-sided cards in the matching
positions and leaves the reverse positions for single-sided cards blank. Front-only
sheets are in `fronts.pdf`. Previously prepared jobs keep their original layout and order.
Every newly generated page, including ordinary sheets and both DFC sides, has a top-margin
tag with the requester, batch name, exact job/packet or sheet identifier, and **FRONT** or
**BACK**. Names are normalized and bounded to fit; unsupported characters appear as `?`
and truncated names end with `...`. The exact `CLC <first-eight-job-ID-characters> DFC x/y`
identifier appears in CLC and alerts. The front of each newly generated sheet with backs
also reads **REFEED FOR BACK**. Card image bytes, three registration marks, crop and
front/back transforms are unchanged.

For jobs claimed by a compatible companion:

1. Print all fronts with blank paper loaded. For a new mixed batch, sheets to refeed come
   out first. Wait for
   explicit CUPS completion for each pass. No automatic back pass follows a front.
2. CLC shows **Fronts printed · backs saved**. Keep the labeled front sheets for later; other queued batches
   can print. Saved backs and their PDFs remain available without a time limit while pending.
   The fronts-finished Discord update does not mention the operator or request a flip.
3. In **Print → Printer → Backs for later**, select the exact saved packet when ready to finish it. A request
   may wait for current printing. Leave blank paper loaded until CLC shows that packet as
   the active reload and sends its flip alert; only then is the physical station reserved.
4. Match the batch and packet labels and check that the front is dry. Remove blank paper
   from the rear feeder, flip and reload the entire matching sheet using the verified procedure, and choose
   **Confirm and print this packet’s backs**. This authorizes only the selected back page, printed one-sided.
5. After CUPS confirms the back pass, the station waits again. Remove the printed output,
   return blank paper to the feeder, and choose **Confirm blank paper is ready**. The confirmation
   must match the current packet or cancellation request. Other printing can then continue.

Repeat selection/reload/clearance for each remaining packet, in any chosen order. A reload
or paper-clearance wait holds the household queue; merely saving backs does not. The holds
survive restarts and alert failures. Notification dismissal never authorizes printing, and
no reload or clearance confirmation unpauses a paused station. Independent applications
can still submit to Epson, so keep the physical queue dedicated while reloading.

Use the batch's cancellation controls to cancel all remaining printing or only its pending
backs. Canceling future backs preserves already completed fronts. If a selected packet may
already be loaded, or a pass may have reached CUPS, the companion holds the station for
inspection and explicit paper clearance. It targets only the exact saved CUPS job, never
every job in the Epson queue. Inspect partial output before requesting replacement printing;
canceling a pass cannot retract sheets that already printed.

If the exact acknowledged job disappears from CUPS during a saved cancellation, look for
**Clear canceled batch with missing history** in CLC Printer. Check that the printer has
stopped, remove printed or flipped sheets, and load blanks before confirming. The companion
checks the local CUPS title and ID again and preserves the original attempt and the separate
clearance receipt. If the original submission has no acknowledged spooler ID, inspect CUPS
using the exact title in Printer. The station stays reserved if the match remains uncertain.

Old PDFs and manifests stay immutable. A legacy `double-faced.pdf` can contain several
alternating front/back pairs and no job-specific printed label. Preview it and inspect all
pages; match the waiting job/packet ID and physical sheet count before reloading the
complete corresponding stack in its tested order. New packet labels cannot be assumed
to exist on older output. Already active legacy jobs finish under their original alternating
front/back protocol; they are not silently converted while paper may be loaded. The server
and companion advertise support for deferred backs before scheduling that workflow.

### Flip alerts

The Mac requests a notification with the **Glass** sound when a selected saved packet is
reserved for reload, and another when blank paper must be returned after its back pass.
Legacy jobs retain their original immediate flip alert. Notifications are reminders only: opening or dismissing
one never authorizes printing. Print → Printer remains the persistent place to inspect
and confirm the exact waiting packet, including while paused.

These options belong in the current Mac user's private mode-0600 `config.json`:

```json
{
  "refeed_notifications": true,
  "refeed_sound": true,
  "refeed_discord_webhook_url": "",
  "refeed_discord_user_id": ""
}
```

Merge those fields into the existing configuration; do not replace its server, token,
driver or state settings. The two flags require JSON booleans and default to `true` when
omitted. Set `refeed_sound` to `false` for a silent Mac notification or
`refeed_notifications` to `false` to disable Mac notifications.

Administrators can connect Discord from **CLC → Print → Printer → Discord printer alerts**.
Save a channel webhook and optional user ID, wait for the Mac to acknowledge the settings,
then use **Send test**. **Disconnect** stores an explicit disabled override so an older
webhook in `config.json` cannot reactivate it. The Mac ledger stores managed settings
privately; keep it in the existing protected state directory and include it in backups.
The server only delivers fixed configuration/test commands; the Mac sends the notification.
Discord queue, completion, flip, printer-error and test messages use the webhook name
**Proxy Balboa**. From **2.57.3**, native print webhooks use pools of short sourced Rocky
film excerpts with visible movie/speaker attribution. Readiness fits queued work, flip
requests and delivery tests; success fits completed jobs/fronts and return-blanks prompts;
setbacks fit faults, cancellation and unavailable monitoring. Monitoring still explicitly
reports unknown status. SHA-256 selection uses event, batch and packet identity or fault
context, so different batches can vary while the same event stays stable across restarts.
It creates no extra delivery or historical replay. Deck/price webhooks and signed slash
replies keep their existing wording. A factual event headline comes first for phone previews. A separate
plain-language details block retains the printer, full batch ID, numbered packet, printed
label, physical sheet count, error and required action as applicable, plus a link to CLC.
Mentions, durable delivery guards and paper confirmations are unchanged; a fronts-finished
message still says its backs are saved for later. Native Mac notifications keep plain wording.
See [notification voice](../../docs/NOTIFICATION_VOICE.md).
An ambiguous test is not automatically replayed. A new button click is a deliberate new test.
Older companions show setup as unavailable until updated. Rolling back below 2.49.0
also ignores managed overrides: an older webhook still present in `config.json` would
become active again. Remove that legacy value before a rollback when delivery must stay
disconnected. The current household config has no legacy Discord destination.

Without managed settings, Discord uses the legacy config below and is disabled while its
webhook URL is empty. A configured canonical
`https://discord.com/api/webhooks/id/token` URL receives the waiting packet details and CLC
link. A nonempty `refeed_discord_user_id` must be a Discord user ID; the message can mention
only that configured user, with role/everyone mentions disabled. From 2.54.0, the ID is used
only for alerts that need operator help, such as a selected paper flip, returning blank paper,
or a printer error. Queued-job, fronts-finished, whole-job completion and test messages never directly
mention a user, even when an ID is configured. Omitting
the user ID sends all messages without a personal mention. Use a normal text-channel webhook; forum/thread query
options are not supported. Keep the webhook out of environment variables, repositories and
logs. CLC encrypts a pending setup command and never returns its URL in public status or
receipts; the browser retains only a recovery request UUID. Active managed credentials
stay in the private Mac ledger and are not included in station telemetry. No Discord
webhook was configured or message sent during this implementation.

Allow notification delivery for the Mac notification sender in System Settings. Notification
permissions, Focus and sound settings can suppress display or sound even when the request
succeeds. Each enabled channel is attempted once per job/packet and attention stage, with durable records
to avoid repeated messages after a restart. Failed or ambiguous delivery is logged without
exposing the webhook, is nonfatal, and is not automatically retried. The explicit reload
hold remains in place; alert failure never silently prints the backs.

The real cached generator was checked offline with one ordinary card and eight synthetic
DFCs on 2026-09-10. All five pages of the ordinary PDF and two DFC packets were rendered,
and labels, paired slots, empty positions and unchanged v6 dimensions were verified.
No paper was printed. Physical v6 cutting and manual duplex proof are still required.

Upgrade the companion before large packet jobs. The claim request advertises its supported
artifact count (43 in v2.60.0, 37 in v2.48.0); older clients default to eight. A larger waiting job stays
queued with an upgrade error before a new durable claim or print attempt is made.

### New-job queue messages (2.56.0+)

When a prepared batch enters CLC's physical print queue, the configured Discord channel
gets a **Print job queued** message with its frozen label, requester, card count, queue
time, batch ID and printer. All mentions are disabled. The message confirms acceptance
by CLC, not submission to Epson or permission to change the paper. Generating PDFs without
queueing, replaying a queue request and selecting saved backs do not create new-job alerts.

Notices arrive through the management heartbeat, independently of print claims, while
the Mac is busy or paused. An offline Mac receives pending notices after reconnecting;
the timestamp records when the job joined CLC. Existing jobs are not backfilled on upgrade.
Events observed with Discord disconnected are skipped rather than replayed on reconnect.
Delivery intent is committed locally before the webhook request. Restarts and lost
acknowledgements cannot duplicate an attempt; failed or ambiguous delivery is not retried.
These informational messages request no Mac notification or sound and never alter printing.

### Job completion messages (2.54.0+)

The configured Discord connection also receives a message when the companion newly
confirms that every required pass in a job has completed in the Mac spooler. It names the
whole deck or standalone print job, retains the batch identity and printer details, and
never directly mentions the configured user. Deferred jobs first send a separate **Fronts
printed · backs saved** update. A finished front pass or an intermediate packet does not
mean the whole job is complete; whole-job completion follows all back passes and final
paper clearance. A job with canceled passes does not send an all-passes-completed message.
Completion can still be observed while
new submissions are paused.

Completion is a spooler receipt, not proof that the cards are usable, correctly aligned,
or ready for cutting. Check the physical sheets separately. The companion does not scan
historical completed jobs to send a backlog after an upgrade or Discord connection.
It records each delivery attempt before sending so a restart cannot duplicate that
attempt. Delivery is best effort: failure or an ambiguous response is not automatically
retried and never changes the print state. A crash between recording job completion and
attempting the notification can leave that completion unannounced.

## Restart, reconciliation and failures

The SQLite ledger uses full synchronous durability and stores immutable job IDs, each pass,
the local recipe fingerprint, submission intent, event IDs and spooler IDs. Before `lp`:

1. Download to a private temporary file with a bounded streaming read; check declared size,
   PDF signature and SHA-256, fsync and atomically rename it.
2. Commit local submission intent, then record `submitting` with CLC.
3. Only a fresh server acknowledgement permits one `lp` invocation. A replayed submission
   acknowledgement enters reconciliation instead of printing.
4. Record the returned CUPS job ID locally before reporting acceptance to CLC. Report
   completion only when CUPS explicitly supplies completed state 9.

A crash or lost response around submission leaves an uncertain outcome. The worker searches
CUPS for the exact deterministic unique title and checks the recorded job ID. macOS
`lpstat` does not reliably display job titles, so the companion cross-checks its queue IDs
with native `ipptool`'s structured, read-only Get-Jobs result. A missing record, expired
history, multiple matching titles or conflicting job ID stops the station; absence is never
treated as success or permission to reprint. Keep CUPS job history available long enough
for recovery. [Apple CUPS source](https://github.com/apple/cups/blob/master/systemv/lpstat.c)

From **2.57.2**, local `lp` commands use macOS's fixed CUPS Unix socket at
`/private/var/run/cupsd`. A read-only queue probe through that socket precedes local IPP
health polling, waking the on-demand scheduler after a clean idle exit. A localhost TCP
poll alone does not wake this Mac's socket-activated service. This does not alter saved
submission or completion receipts.

### Recover interrupted pages (2.57.0+)

New CLC submissions explicitly use `job-error-policy=stop-printer` and positive
`job-cancel-after=2147483647` seconds (about 68 years). This prevents CUPS' default
three-hour watchdog from discarding a paper-out pass. It changes only that CLC job, not
global scheduler configuration or another application's submissions. Do not replace the
value with per-job zero: Apple's scheduler sets an existing attribute's deadline to the
current time plus its value. See [Apple CUPS scheduler](https://github.com/apple/cups/blob/v2.3.3/scheduler/job.c)
and [documented scheduler defaults](https://www.cups.org/doc/man-cupsd.conf.html).

Use **CLC → Print → Printer** after fixing the device and loading correct paper. The
companion exposes the exact batch/artifact/pass, CUPS ID, attempt and current physical
page order. Recovery requires the batch owner or a CLC administrator; household station
control permission alone does not grant access. It also requires a known healthy device,
an unpaused station and explicit
paper-ready confirmation. Pending/processing passes continue in place; an exact held pass
can be released with its original spooler ID. This path does not submit another PDF copy.

From **2.57.1**, the companion can distinguish stale local paper status from a current
device fault. This fallback runs only when the local queue is idle and accepting, every
job in that queue is terminal, and only the recognized paper-needed/empty condition remains.
It discovers the device from the configured DNS-SD queue and requires a fresh idle, healthy
response with the matching printer UUID. Paused queues, driver/storage faults, unknown
status, other errors or identity mismatches stay blocked. The read-only check does not
change printer settings, clear history or issue any resume/reprint action. Exact recovery
and paper confirmations still apply.
Discovery is limited to four seconds and the direct IPP probe to eight seconds; responses
are bounded. Nonempty CUPS job history and scheduler status are rechecked after the probe,
so newly active jobs or faults take precedence. No ready result is cached. The status says
**Printer device is ready (verified directly)** while preserving a canceled/aborted pass's
separate recovery requirement.

Canceled, aborted or stopped passes require inspecting printed labels and selecting the
first unprinted **position in the displayed physical order**, accounting for reverse
output. If physical pages are `18, 17, 16, …, 1` and the first two printed, position 3
means start at PDF page 16. A stopped pass must be confirmed canceled before replacement.
Positions always refer to the current interrupted attempt, including an earlier recovery's
remaining-page subset. If the queue itself is paused, inspect and resume it on the Mac;
recovery never enables a whole queue that may also contain unrelated jobs.
The selected remaining pages use the same frozen PDF/hash and recipe with a new attempt
ID/title; archived attempt receipts preserve the earlier outcome. Lost replies and repeated
commands reconcile against durable authorization rather than printing twice. CUPS counters
do not prove which physical sheets survived, and missing/ambiguous title or ID history
cannot authorize recovery. Back passes additionally require checking/reloading the matching
front sheet and confirming it in CLC; blank-paper clearance still follows completed backs.

The native companion advertises `printRecovery: true` when claiming jobs. Older companions
cannot claim a job containing a recovery `attemptId`; keep 2.57.0 or newer installed
until that work is finished or canceled.

To deliberately abandon an unresolved batch with no saved cancellation, inspect its output, clear the feeder
and manually cancel any remaining unsafe CUPS job. Stop the foreground worker (or unload
its login agent), then explicitly release the blocked job:

```bash
python3 companion/mac/clc_print_station.py release JOB_ID --paper-cleared
```

This records an abandoned reconciliation with explicit paper clearance and releases the
station; it never resubmits the uncertain job. A rejected request with no physical passes
is recorded as a pre-submission failure. Recovery within a saved batch uses the explicit
remaining-page controls above; printing an abandoned batch requires a new reviewed request.
Network/report retries reuse durable event IDs. Recipe or queue changes during an
active job are rejected; restore the original settings to finish that job consistently.
The fingerprint includes the companion's fixed page settings as well as local driver
options. Finish or reconcile active batches before updating the companion. Versions before
2.44.2 omitted landscape and fixed settings from the fingerprint; old in-flight records
will stop under the new code rather than silently change orientation. Use the prior version
to reconcile those batches first; never erase receipts or rewrite fingerprints to resume.

PDF limits default to 1 GiB per artifact and 2 GiB per job. Hashing and downloading stream
in 256 KiB blocks. The worker removes completed, failed or canceled jobs' downloaded
PDFs 24 hours after generation. For older jobs without a generation timestamp it
uses the earlier of the file's modification time and the job's terminal update.
Existing `retention_days` values above one are capped at one day in memory.
Active, uncertain, saved-back, reload and paper-clearance files stay protected.
Once those jobs are resolved, overdue downloads can expire on the next poll. CLC-side
cancellation of dormant backs is reconciled by the Mac without printing or historical alerts.
Job/pass/event tombstones remain in the
ledger to prevent duplicate submission. Do not delete the ledger to retry a print.

## Optional start at login for a source checkout

Use an absolute Python executable and keep this checkout/path stable. The following command
only writes a user LaunchAgent plist; it does not load launchd or contact the printer:

```bash
python3 companion/mac/clc_print_station.py write-launch-agent --output "$HOME/.config/clc-print-station/local.clc.print-station.plist"
```

Review the generated file after completing the proof. To enable it yourself:

```bash
mkdir -p "$HOME/Library/LaunchAgents"
cp "$HOME/.config/clc-print-station/local.clc.print-station.plist" "$HOME/Library/LaunchAgents/"
launchctl bootstrap "gui/$(id -u)" "$HOME/Library/LaunchAgents/local.clc.print-station.plist"
```

To stop it:

```bash
launchctl bootout "gui/$(id -u)" "$HOME/Library/LaunchAgents/local.clc.print-station.plist"
```

The agent runs when this Mac user is logged in. Sleep/offline time leaves jobs queued on
CLC. Logs are in the configured private state directory; rotate them as part of local
maintenance. Changing the checkout location requires regenerating the plist.

## Protocol and tests

The companion uses Bearer station authentication on `/api/print-station`: `POST /claim`,
artifact `GET`s from same-origin URLs, and idempotent `POST /jobs/:id/report` events.
Claims include immutable manifest SHA-256, recipe ID, PDF sizes/hashes/page maps and durable
pass states. A PDF download-only job is never claimed. Lease heartbeats retain the claim;
submission/manual-refeed/uncertain states are never automatically requeued for printing.
The companion refuses external download origins and all HTTP redirects, keeping its token
on the configured CLC origin. [CUPS command options](https://www.cups.org/doc/options.html)

### CLC station controls

Open **Print → Printer** in CLC to see this Mac's heartbeat, printer check, version, proof
flags, active batch, saved backs and recent events. Authorized household print users can
pause/unpause, select saved backs, confirm the exact packet reload, and confirm paper
clearance. Batch cancellation respects owner/admin permissions. Administrators have
version controls when a managed installation is available; a source checkout reports those
as unsupported. The existing CLI controls remain available.
From 2.57.0, exact interrupted-pass recovery is also available here. It preserves submitted
attempt history and cannot clear another job's paper reservation.

`run` now reports setup health even with `recipe_verified: false`. It does not claim jobs
or submit pages until the local recipe is verified and the station is unpaused. A failed
management heartbeat blocks fresh claims/submissions; submitted jobs retain their original
reconciliation path. The Mac has no inbound control listener and does not enable printer
sharing. Proof flags, queue and Epson options cannot be changed remotely.

Administrators can separately connect **Discord printer commands** in Printer. The existing
Discord webhook is send-only. Inbound `/proxy status` and `/proxy continue batch:UUID`
use a Discord application's raw signed interactions endpoint on CLC, not a Mac listener.
The configured server/channel/operator must match and the linked CLC account must remain
an active administrator. For canceled/stopped fronts, `sheet:N` names the first unprinted
position in status's physical order. Continue explicitly confirms printer/paper readiness;
backs still require the matching-front check in CLC. Replies are private, mention-free and
acknowledge a queued request, not print completion. The one-time bot token is discarded
after command registration. See [application setup](../../docs/PRINT_WORKFLOW.md#continue-from-discord).
Tests use signed fixtures and mocked transports, with no real Discord sends.

Controls arrive through `POST /api/print-station/heartbeat` alongside status, recent bounded
events and durable receipts. Pause/refeed changes and their receipts commit together in the
local ledger. Replays never reapply a control, and changed payloads under the same ID are
rejected. Refeed includes the current job and back-pass artifact; paper clearance also binds
the exact current packet or cancellation request, so an old confirmation cannot release a
later load from the same batch. Controls expire after
five minutes; a delivered control's late receipt still records what actually happened.
The local ledger retains control tombstones and the latest 200 diagnostic events. Version
changes require no active physical batch, preserve the ledger/configuration and leave printing
paused until an operator unpauses. Never remove receipts to force an update or reprint.

```bash
python3 -m unittest discover -s companion/mac -p 'test_*.py'
```

Tests use fake HTTP responses, a fake spooler and temporary ledgers. They cover crashes at
the submission boundary, replayed authorization, lost acknowledgements, unknown history,
duplicate titles, all-front scheduling, saved-back retention, later packet selection,
exact reload/clearance identity, cancellation during CUPS completion, dormant cancellation,
legacy workflow and rollback compatibility, process locking, exact options, hash/size checks and token
permissions. Where `ipptool` exists, one test runs only that read-only command against a
disposable loopback IPP fixture to validate the actual native plist contract. No test sends
anything to cupsd or a real printer. The suite also runs on Linux CI without CUPS installed;
the native IPP test is skipped when `/usr/bin/ipptool` is unavailable or not executable.

## Printer-error alerts (2.53.0+)

The same Mac/Discord connection used for flips also reports printer errors from structured
local CUPS status and the active CLC pass. Paper empty/jam, stopped/held/aborted passes and
reported offline/filter faults identify the batch and pass that needs attention.
Status checks run about once a minute. Unknown Epson warning
codes are displayed as unconfirmed status; low-supply warnings alone do not send alerts.
Driver/CUPS visibility and an awake Mac are required.

From **2.57.2**, failed telemetry/driver reads always remain `known: false`. Idle failures
stay in CLC's status/log without an operator mention. After two consecutive failed checks
with an existing physical pass and saved spooler ID, a deduplicated **Print status
unavailable** monitoring alert may mention the operator and includes the batch, pass and
spooler ID. It reports that completion cannot currently be verified, not a confirmed
physical printer fault. Unknown reads neither clear an existing fault episode nor change
job state, retry printing or erase saved completion evidence.

From 2.53.3, health telemetry includes `known` and a separate `advisories` array. The exact
`com.epson.INKCHECKALERT_005-warning` code is a routine ink-tank reminder, verified against
the installed ET-8550 PPD's `cupsIPPReason` entry. It does not raise an error alert or hide
a simultaneous real fault. The UI shows the health explanation and informational reminders
in the main overview; unknown status is distinct from a confirmed fault. Other unknown
Epson codes stay unconfirmed and cannot clear an active fault episode.

Each fault/channel is reserved in SQLite before delivery and suppressed across repeats,
restarts and ambiguous responses. A healthy read ends the episode, allowing notification
of a later recurrence. No alert pauses, resumes or retries a print. The new fixed
`get-printer.test` and `clc_printer_health.py` are included and verified in new bundles;
older version packages retain their existing validation rules for rollback.

CLC's Printer page shows batches saved in CLC as well as actual Epson-spooled passes.
Administrators see all household batches and can request cancellation of remaining work.
Pre-submission cancellation removes pending work directly; an active CUPS attempt or loaded
back packet requires the native cancellation and paper-clearance sequence above.
Multiple queued batches are allowed. Native protocol requests have a separate authenticated
rate budget so browser traffic cannot starve heartbeats and reconciliation.
