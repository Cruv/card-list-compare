# Connect CLC, ManaSync, and Mana Pool

Use the integrated CLC checkout with the updated ManaSync server. Each application keeps its own
accounts, database, and secrets. An explicit user-granted connection maps each account.

## Source checkouts and paired verification

The ManaSync repository was supplied on 2026-09-11:
[dennysparking/manasync](https://github.com/dennysparking/manasync). Current CLC source lives on
[`main`](https://github.com/Cruv/card-list-compare). The historical paired verification used CLC
`b520c5c` (v2.48.1) for deck-creation/proposal size compatibility and ManaSync
`codex/clc-bridge-verification` at `9658bbd` for the source resolver, verification harness, and
etched-finish safeguards. The [paired verification record](MANASYNC_REVIEW.md) identifies both
tested revisions.

For a new working directory, clone the two repositories as siblings:

```sh
git clone --branch codex/clc-bridge-verification https://github.com/dennysparking/manasync.git
git clone --branch main https://github.com/Cruv/card-list-compare.git
cd manasync
export CLC_SOURCE_PATH="$(cd ../card-list-compare && pwd)"
npm ci
npm --prefix "$CLC_SOURCE_PATH" ci
npm --prefix "$CLC_SOURCE_PATH/server" ci
```

Use existing clones if already present; set `CLC_SOURCE_PATH` to their actual absolute CLC
path and record both selected revisions before verification. The 2026-09-11 local clones
are `/Users/cruv/GitProjects/manasync` and `/Users/cruv/GitProjects/card-list-compare`.
ManaSync's verification branch contains the source resolver and compatibility fixes beyond
its `main` baseline; cloning that unchanged baseline alone does not reproduce this setup.
`CLC_SOURCE_PATH` selects local build/test code, not the deployed app's API address. An
explicit relative path resolves from the command's working directory; without a value,
the harness retains `companions/clc` inside ManaSync as its legacy fallback. Always set it
explicitly for these separate checkouts; a shell export overrides ManaSync's `.env` value.

From ManaSync, configure a local PostgreSQL connection in private configuration with a role
allowed to create disposable test databases, then run:

```sh
PRINT_ENABLED=false node --import tsx scripts/verify-clc-bridge.mjs
```

The harness selects fresh PostgreSQL and CLC SQLite state and disables real print generation
and station credentials. For browser checks, build both frontends with `npm run build` and
`npm --prefix "$CLC_SOURCE_PATH" run build`, install/configure Playwright Chromium, then add
`CLC_BRIDGE_BROWSER=1` to the command. `CLC_BRIDGE_ARTWORK_ONLY=1` narrows the browser journey
to pending quantities and artwork. These checks use synthetic artwork and confirmations;
they do not prove Epson output, paper handling, cutter geometry or physical iPhone behavior.

ManaSync's `docker-compose.integration.yml` uses the same `CLC_SOURCE_PATH` for its CLC
build. Follow its [connected-app setup](https://github.com/dennysparking/manasync/blob/main/docs/connected-apps.md)
for the separate integration project, private secrets and host ports. Do not rebuild an
existing production stack merely to run the disposable HTTP harness.

## Operator setup

Run the CLC backend with a durable `DB_PATH` and its existing `JWT_SECRET`. CLC generates a
separate `.manasync-bridge-key` beside the database. Back up the database and this private key;
for managed secrets, set `MANASYNC_BRIDGE_KEY` to a base64 encoded 32-byte key instead. Keep
this key separate from ManaSync keys and JWT signing secrets.

In **Connections**, use the default `https://manasync.net` or enter a URL reachable from
the CLC server under **Using another ManaSync server?**. Any HTTP(S) domain or port works
without a server allowlist, including custom reverse-proxy paths. For example,
`https://manasync.example.com`, `http://192.168.1.10:9090`, or
`https://cards.example.com/manasync`. A bare domain defaults to HTTPS; include `http://`
for an HTTP-only LAN service. Credentials, query strings, and fragments are not part of
the backend URL, and redirects are not followed.
In ManaSync's disposable Docker integration stack, the browser opens CLC at
`http://localhost:8080` and ManaSync at `http://localhost:8081`, but CLC's outbound connection
uses **`http://app:8081`**. ManaSync's CLC connection uses **`http://clc`**.

## Paused account delivery

Suspending a CLC account pauses its ManaSync requests, including queued confirmations,
dismissals, and artwork uploads. The outbox keeps its original operation IDs, credentials,
and payloads. Reinstating the account lets those same operations resume; it does not create
new inventory increments. A request already sent before suspension may finish remotely,
so receipt recovery still uses the original identity.

## Connect your accounts

1. Open **Connections** in CLC (under **More** on phones). The default address is
   `https://manasync.net`; **Open ManaSync** opens that app.
2. In ManaSync, choose **More → Integration access → Personal app tokens**. Leave the
   default CLC name and permissions (**Read collection and availability** and
   **Add/move/adjust proxies**), then create and copy the token. These are
   `inventory:read` and `proxies:write`.
3. Paste it into CLC and choose **Connect my account**. CLC reads the integration context
   and containers to verify the grant, then displays the account name and last check time.
   The plaintext is cleared from the form after success and saved encrypted server-side.
4. A different deployment can be entered under **Using another ManaSync server?**.
   Bare domains use HTTPS. A copied trailing `/api/v1` or `Bearer ` token prefix is
   normalized; embedded credentials, query strings and fragments are rejected.
5. **Check connection** verifies the existing saved token without changing inventory.
   A failed upstream token check leaves the CLC login intact and explains how to reconnect.
6. Optional deck access works in the opposite direction. Open **Let ManaSync use your
   CLC decks** to create a CLC `decks:read` token; add proposal/creation permissions only
   when wanted. Paste that token into ManaSync’s **More → Connected apps** CLC connection.
   See [proposal workflow](MANASYNC_PROPOSALS.md).

`POST /api/manasync/connection/check` requires the ordinary authenticated CLC session.
It checks `/api/v1/integration/context` and `/api/v1/containers`, and only updates the
local verified status/container cache when the saved credential, account, actor and URL
still match the original read. Concurrent disconnect or rotation cannot revive a stale
connection. Existing pending/outbox operations retain their original identity.

Reachability and account authorization are separate. Read-only probes from the household
CLC container to `https://manasync.net/api/v1/integration/context` and `/api/v1/containers`
returned JSON 401 responses during this redesign: DNS, HTTPS and routing worked, but an
account token was still required. No production collection connection or inventory grant
was created by visual QA. Hosted ManaSync currently uses manual personal tokens, not an
OAuth/pairing flow; the guide reflects that actual contract.

### The two tokens, and which app holds which

The bridge is two independent one-way connections. Each application issues one token, holds
the other application's token, and can revoke either side alone. They are never interchangeable:
each is rejected by the other app's routes.

| | **Outbound: CLC → ManaSync** | **Inbound: ManaSync → CLC** |
| --- | --- | --- |
| Issued by | ManaSync (its API tokens screen) | CLC (Settings → integration access) |
| Held by | CLC, in `manasync_connections.token_cipher` | ManaSync, in its encrypted credential store |
| Scopes | exactly `inventory:read` + `proxies:write` — a token carrying anything else is refused at connect time | `decks:read`, plus `decks:propose` to send edits for review, plus `decks:create` only for immediate deck creation and provider-source tracking |
| Used for | ownership/shortage reads, `POST /api/v1/inventory/commands`, proxy artwork upload, pending-plan publish and confirm | `GET /api/integrations/v1/context` and `/decks`, `POST /decks`, `/decks/track-source`, proposals |
| Storage | AES-256-GCM under `.manasync-bridge-key` beside `DB_PATH`, or `MANASYNC_BRIDGE_KEY` | AES-256-GCM under ManaSync's `ENCRYPTION_KEY` |
| Revoking it | CLC stops reading ownership and stops delivering confirmations; saved confirmations wait for a reconnect of the **same** account | ManaSync stops importing decks and marks the connection `needs_auth` with a Reconnect action |

A pending write belongs to the original backend, account and actor. With a replacement
actor on the same account, choose **Inspect receipt and holding** for a confirmation
or **Inspect decision receipt** for a dismissal.
Retrying the write requires the original actor. Switching accounts keeps the earlier
account’s saved work available for reconciliation when it reconnects.

## Ownership and buying originals

After **Review print list** in the Print tab or standalone print lists, the selected print list
shows ManaSync ownership. Expand **Buy missing originals** to find the
**Review missing cards in Mana Pool** link. Whole-snapshot, changes,
and sideboard choices use the reviewed print quantities. Printing remains available whether
you own the cards or choose to shop. The same check is available in Cards under
**Ownership & shopping → ManaSync ownership and Mana Pool shopping**.
One original in any printing covers unlimited proxy copies across all decks. CLC checks
logical-card ownership and identifies incoming originals; it does not compare print
quantities with inventory or consume copies already allocated to another deck. There is
no exact-printing ownership selector. A failed connection or unresolved logical card is
shown as unknown; shopping never treats unknown as zero.
Tokens with the same name can have different Oracle IDs. CLC checks those variants
separately. If a name-only inventory record could refer to either variant, its
ownership stays unknown until the identity is resolved.

Select missing cards for the shopping list and use the Mana Pool review link, or copy the text.
The link uses Mana Pool's `/add-deck?deck=` UTF-8/base64 prefill. Long lists use the copy/paste
fallback. The list requests one original per missing logical card, deduplicated across
printings; chosen proxy artwork does not create a requirement to buy that printing.
Review Mana Pool's parsed list and printing options before buying; CLC does not submit an
order. `realOwned` already includes incoming originals, so incoming is not added again.
Incoming originals prevent duplicate purchases, and proxies do not establish original
ownership. Shopping selections never change print or physical-confirmation quantities.

## Physical printing

Prepared native PDF batches automatically appear in **ManaSync → Proxy binder → Pending
prints**, with planned quantities and the exact artwork. These records are outside inventory:
they do not establish original ownership, satisfy deck allocations, or count as reusable proxies.
CLC retains the images and publishes the plan when its connected ManaSync account is reachable.

After printing, confirm usable copies and a physical destination in ManaSync, or open the
batch's **Confirm usable copies** panel in CLC. Both apps use the same pending record.
Confirming eight of ten adds eight proxies and leaves two pending. **Dismiss remaining**
closes those two as failed/cancelled without removing the eight already confirmed. CLC
refreshes the result and stops requesting quantities that were resolved in ManaSync.
Lost responses replay the same saved decision. Conflicting decisions from two clients require
fresh review of the current pending revision before any further inventory mutation.

### Refresh and delivery limits

Published plans, including confirmed/dismissed records, do not generate automatic remote
reads while idle. The background worker publishes unpublished plans and recovers saved
publication/cancellation work with bounded backoff. Automatic publication attempts stop at
six; definitive authorization, unsupported-API and artwork-quota failures hold a plan for
review earlier. Existing over-budget plans are held too. Frozen IDs, creation payloads,
artwork and confirmation receipts remain intact.

Opening **Confirm usable copies** or choosing **Refresh records** uses one owner-scoped
`GET /api/v1/pending-proxies` to reconcile known records. The CLC refresh route accepts
optional `deckId` and `printJobId` scope; it no longer processes the first 100 account rows
one at a time. Reads and failures are coalesced/throttled for one minute per user, backend,
account and token identity. Destinations use the same private read protection. These are
server-memory caches, not public CDN caching. Unknown/missing records are never inferred
confirmed or discarded; older revisions cannot overwrite newer local receipts.

Visible, expanded confirmation panels poll CLC's local ledger every 15 seconds. Hidden or
collapsed panels stop. Opening or resuming requests one shared remote refresh. The panel shows
the time the server last fetched those quantities from ManaSync, including when the one-minute
cache supplied the response. Routine ticks read the local ledger and keep that time. Refreshing
records does not restart held uploads.
After resolving an error, choose **Retry sending saved plan** for that item. The owner-scoped
`POST /api/manasync/print-queue/:id/retry-publication` requires the reviewed
`expectedConnection`, recovers the original pending ID before another upload/create, and
preserves all original payload bytes. It does not requeue a physical print or acquire inventory.
Confirmation/dismissal operations retain their separate durable replay and revision guards.

### Manual print records

Use **Record a manual print** in a deck to record copies made outside a CLC PDF batch.
**Manual print records** retain these entries and their confirmation/retry history across
restarts. These controls do not generate PDFs or submit a physical print job. Use the deck
**Print** view for actual PDF jobs; its batches have their own **Confirm usable copies** action.
Downloading images, generating XML/ZIP/PDF files, queueing jobs, and Mac spooler completion
never acquire inventory. Confirm only usable physical copies after checking the output.

After printing, enter only the quantity physically printed and choose a destination
(default Unassigned). Confirming two of five persists one two-card increment before delivery;
confirming three later persists a second increment. Cancelling remaining plans leaves confirmed
prints intact. A deliberate reprint starts another queue item and receives new operation IDs.
Disconnected confirmations stay in CLC and can later be explicitly reported to the shown account.

Each connected increment freezes its UUID, exact command, card metadata, destination, original
encrypted token, account, and backend. Known printing/oracle IDs are preserved. A lost response
retries identical bytes with the original actor. Only a valid ManaSync receipt marks it reported;
its lot identity is retained. Before recording a manual confirmation, CLC checks the destination
against the shared short-lived ManaSync location cache. During a temporary outage it can use
the last saved locations for that same connection.

Every confirmation that has not been recorded carries a status, the reason behind it, and
whether a person can retry it:

| Status | Meaning | Retry |
| --- | --- | --- |
| `local` | Saved with no connection; never submitted. | Attach it to a connection (**bind**) instead. |
| `pending` | Transport or server error; retrying automatically with backoff. | Automatic, up to six attempts. |
| `gave_up` | The automatic attempts are exhausted. | **Retry original operation** — the same UUID, and the automatic budget starts over. |
| `reconnect` | ManaSync rejected the token (401). | Reconnect the original account, then retry. |
| `blocked` | ManaSync refused permission for the saved token (403). | Restore access for that token or inspect the receipt using the original account. |
| `rejected` | ManaSync refused the request itself (other 4xx). | Review the error before retrying the same request. |
| `review` | A conflict (409) or a changed connection; delivery is uncertain. | Inspect the receipt and holding first. |

A retry returns the saved operation and its current delivery state. Manual records reserve the
copies in all saved confirmations. Native plans hold further confirmations while an earlier
decision is pending, blocked, needs the original token, or has exhausted automatic attempts.
Revision checks protect new native decisions after a rejected or stale one.

CLC removes cancelled manual items older than 90 days when they have no saved operation or
published plan. `MANASYNC_PRINT_RETENTION_DAYS` changes this interval, and `0` disables pruning.
CLC retains native batches, artwork, and all confirmation receipts for recovery and holding
corrections. Holdings remain in ManaSync.

If the connection changes, old increments stop delivering. **Inspect receipt and holding** uses
the current token to read the same account's historical receipt for the original actor and
current holdings. A valid receipt resolves an uncertain delivery without acquiring again.
Missing receipts or changed holdings require review; CLC never sends the original acquisition
through a replacement actor just because a receipt is absent.

A reported holding can be inspected and adjusted to an explicitly reviewed total with a reason,
or moved to a physical location. These use new durable operation IDs and the displayed lot
revision. A concurrent inventory change fails visibly and requires inspecting/reviewing again.
The Proxy binder remains a virtual view across these physical locations.

## Keep the actual proxy artwork

When a native batch's immutable PDFs are ready, CLC retains verified copies of the exact
front/back images and publishes its pending plan automatically. **Confirm usable copies**
opens the shared review and retries staging if required. Confirming usable quantities adds
those images to the new proxy holdings; a deliberate reprint uses a new native print batch.

CLC groups copies by card identity and front/back image hashes. Reopening the same batch
reuses its confirmation items after PDF cleanup. Automatic staging saves the images before
cleanup. Back up the database, bridge key and any protected originals still required by the
outbox in `manasync-artwork/` beside `DB_PATH`.

After 24 hours, CLC can remove a local Scryfall image once **every** reference for that
owner belongs to an expired job with a verified manifest, exact printing ID and acknowledged
publication to ManaSync's matching account and image addresses. Unfinished physical jobs,
newer references, saved MPC originals, unpublished or held plans and legacy uploads keep
their copies. Maintenance scans run on startup and hourly without downloading artwork.

Reopening a published plan reuses its saved record. If its preview has expired, requesting
the image retrieves the original face from Scryfall and verifies the file format, byte count
and SHA-256 against the batch. The preview is served without saving a new local copy. If the
provider is offline or the artwork has changed, the preview is unavailable. The pending
record and artwork already uploaded to ManaSync remain intact.

Before publishing a pending plan, CLC uploads each retained JPEG/PNG face using
`PUT /api/v1/proxy-art/:sha256` with the original scoped token and expected account. The
response is `{ sha256, url, contentType, bytes }`. Each face is capped at 20 MiB and its
SHA-256, type, byte count, and returned account-specific URL must match. The unchanged
pending plan includes `card.proxyArtwork: { front, back? }`, referencing those URLs;
Scryfall/oracle card identity remains separate. Upload retries deduplicate by account/hash.
Only an acknowledged inventory receipt marks a confirmed increment reported.

The pending-plan API is `PUT /api/v1/pending-proxies/:id` with an immutable
`{source:'clc',sourceRef:jobId,card,quantity,label?}` body. Repeating that ID and payload
returns the same plan. `GET` of the item returns current confirmed, dismissed, and remaining
quantities plus confirmation history. `POST /:id/confirm` uses
`{operationId,quantity,containerId,expectedRevision}`; `POST /:id/dismiss` uses
`{operationId,expectedRevision,reason?}`. Confirming and acquiring proxy inventory happen in
one ManaSync transaction. Planned card/artwork metadata stays immutable across both decisions.

ManaSync stores the image bytes in its database, so its backups and proxy holdings retain
artwork independently of CLC. The Proxy binder displays this art, including its back face;
normal catalog enrichment does not replace it with Scryfall images. Previously queued manual
confirmations without a print-manifest attachment keep their normal card artwork. A ManaSync
version without the artwork/pending endpoints leaves the batch waiting with an update
message; CLC never silently discards the art or changes its operation ID. Native pending
decisions require a connection to the originally selected account and backend.

## Reading decks from CLC

`GET /api/integrations/v1/context` answers what this token may do — `capabilities`
(`proposals`, `deckCreation`, `sourceLinks`, `sourceTracking`) plus its `scopes`, `instanceId`
and `accountId`. Ask it before offering an action; it never lists decks.

`GET /api/integrations/v1/decks` returns every deck with **every** snapshot: its exact text,
hash and parsed cards. `GET /api/integrations/v1/decks?include=latest` returns the same decks
and markers but only the current and paper snapshots, with their IDs, text and hashes and
without parsed cards. The response echoes `include: "latest"`. A collection mirror can use
that option for routine reads. An older CLC ignores it and returns the full listing, which the
same ManaSync decoder can read. The checked-out ManaSync client at `f6d4241` still requests the
full listing. Switching its routine reads to `include=latest` is a follow-up in that repository.

## Validation

Run `npm test`, `npm run lint`, and `npm run build` in CLC. Bridge regression tests cover
scope/account isolation, encrypted credentials, offline and partial confirmations, duplicate
requests, lost replies, immutable retries, credential rotation and historical receipts,
correction revisions, ownership unknowns, exact printings, UTF-8 purchase links, and batched queues.
ManaSync's `scripts/verify-clc-bridge.mjs` exercises both actual servers using disposable state.
