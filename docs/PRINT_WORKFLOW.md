# Household PDF and printing workflow

Status: CLC includes comparison-to-print handoff, editable artwork review, PDF generation, artifact downloads, the household
station API and a native Mac companion. The owner accepted the Mac Adobe color test and
corrected companion sheet.

Standard US Letter batches use `letter-standard-v6`. New A4 batches use Crowned A4 Portrait 3×3,
Portrait 3×2 or the [Dahle 550 manual strip layout](DAHLE_A4_PUNCH.md), which is also available in US Letter.
All three align each card’s short edge with the sheet’s 210 mm edge and
its long edge with the 297 mm edge. The [October 15 owner report](HOUSEHOLD_PRINT_RECIPE.md)
accepts the working Letter printing path. Cutting and manual duplex checks apply to
unproven setups or relevant changes. Each station A4 recipe has its own physical proof flags.

## Print from comparison results

Choose **Print cards** from Compare, a deck changelog or snapshot comparison. The action
opens standalone print lists with the complete Before and After texts used for those displayed results.
It defaults to the positive physical-copy difference; choose the full After list to print
everything instead. Search filters in the changelog do not change this input. Even an
identical comparison can open review and switch to the full list.

The handoff survives sign-in in the same browser tab and is isolated from other signed-in
accounts. If a draft is open in Print, choose whether to use the compared lists or keep the
draft; an unresolved batch request must be recovered before replacing its input. The
comparison becomes a standalone batch, with no new deck or snapshot. Both raw texts and
the comparison mode are frozen privately with the job; public summaries expose hashes.

## Standalone print lists

Open **Print → Print a card list** in the navigation to create an ad-hoc batch. Give it a name, then
paste cards, upload a text/CSV list, or import a supported deck URL. Importing here copies
the list without tracking the deck. Quantities and exact set/collector metadata use the
same card-list format as Compare. Paste in the text box and keep editing, or choose
**Review import** to check how CLC reads the text. Include the sideboard when wanted, review the Scryfall
front/back artwork, then **Generate PDFs** or **Generate & print**.

Leaving Print, reloading or closing its browser tab clears the unfinished selection, including
extra cards, tokens, skipped cards and batch-only artwork choices. Each open tab has its own
working list. Choose **Start new list** in Prepare or Batches to clear it during the same visit.
A new list uses your saved paper default. To keep the imported
list and remove only its additions, open **Add extra cards** and choose **Clear extra cards**. Recover any pending
batch creation before starting over.

Prepared batches are kept in
that account’s print-list batch history, including downloads and the same ManaSync pending-proxy
confirmation as deck batches. No tracked deck, snapshot or paper marker is created.
Standalone lists use Scryfall artwork; saved MPC artwork belongs to tracked decks.
The list name and exact reviewed text are frozen into the job. Later draft edits leave
existing batches unchanged. Uncertain creation requests retain the same key and exact list
across reloads, just like tracked-deck batches.

Ordinary fronts and double-faced packets follow the same recipe, labels, flip alerts and
explicit reload confirmation below. Separate batches never share a sheet.

## Preparing cards and following batches

Open **Print → Print a card list** for an ad-hoc list or **Deck → Print** for a saved deck.
Each has **Prepare** and **Batches** views. Prepare contains Choose cards and Review;
switching to Batches preserves the draft for the current visit. Once CLC confirms batch creation,
Prepare starts a fresh selection. An uncertain creation request remains recoverable across visits. Batches is scoped to
that deck or the account's standalone print lists. **Print → Printer** consolidates all
batch statuses across both sources: saved PDFs, jobs waiting in CLC, passes at Epson and
completed, failed or canceled records. Administrators see every user's summaries; other
signed-in users see their own. Downloads and private deck links remain owner-only.

For a saved comparison, choose **View batch → Card swaps**. The list uses the
before and after texts captured with that batch, including the sideboard when selected.
It counts copies by card name and shows extra batch copies and incoming cards to supply
separately. Owners can copy the list for Discord, one message at a time for longer lists.
The saved comparison remains available after the PDFs expire.

Review shows the selected whole-list/changes mode and source counts, then the copies
removed by the baseline, basic-land exclusion and manual selection. A card entry can have
multiple physical copies; view filters never remove copies from the order. The supplied
Jin Sakai example has 95 entries and 100 copies. All basics excluded removes eight copies
across three entries, leaving 92. A comparison can subtract additional shared copies.
Pasting or importing a replacement standalone list detaches an earlier comparison baseline;
an intentional Compare handoff retains its captured Before and After lists.

Artwork appears before secondary controls. **Edit selection** contains extra cards,
removed cards and options. One footer contains the final totals and generation actions.
A compact current-job link remains available while preparing the next list.

Choose **Add tokens** to browse tokens linked to your cards on Scryfall or search
by token name. Select multiple printings with checkboxes or choose **Select all shown**.
Each starts at one copy, with an optional quantity adjustment. **Print tokens
double-sided** starts checked. The picker pairs different selected tokens on one
card and shows the front, back and physical copy count. Up to 500 selected token faces
can fit on 250 cards. Adding a paired or front-only copy keeps the backs on existing copies. A factory double-sided
printing starts with its original two faces. If a selected token has no match,
the picker can use another distinct related or shown token. The pairing review
lets you swap faces or choose a different back. Uncheck the option for front-only copies.
You can start a tokens-only standalone list this way, or include tokens as extras
in a deck or comparison batch.

In a saved deck’s **Print** tab, choose **Tokens only** under **What to print** and
select the tokens for the target snapshot. The batch includes just those copies,
appears in the deck’s batch history, and skips ManaSync inventory confirmation.

In a saved deck, choose **Whole snapshot** or **Changes between snapshots**. The paper-deck
marker is the default baseline when present. Both modes use the exact target printings.
**Latest snapshot** is checked again at generation. If another version has arrived,
review the updated list or explicitly select the older version to print its artwork. Sideboards are optional and off
by default. **Review print list** resolves the selected printing and displays its actual
front/back thumbnails, source, copy count and double-sided status. The preview shows the total
copies and how many sheets print front-only or need a flip. Missing faces or unresolved printings block generation before a job is created. Then choose
**Generate PDFs** or, for an authorized household
account, **Generate & print**. Ready PDFs can also be queued later.

For meld cards, add the individual fronts in the quantities you want. Gisela (INR 24) and
Bruna (INR 14) each print with the complete Brisela on the reverse, fitted to one card.
When they meld, turn them over and stack the two cards with Brisela showing. Either
front can also print on its own. **Pick art** previews the result linked to that printing
and lets you select Scryfall artwork for a meld card in a saved MPC list.
Saved v2.76.0 batches keep their original half backs when regenerated. Start a new
print review for full-result backs.

In print review, choose standard **US Letter**, one of the two **Crowned A4** portrait
presets, or the **Dahle 550 + 63×88 R3 Punch** preset in A4 or US Letter. You can
save a default for your account in this browser.
The batch keeps that choice through generation, printing, saved backs and interrupted-pass
recovery. Saved standard A4 and Crowned A4 Landscape batches remain available with their
matching PDFs and station recipes. Older batches without a saved paper size use US Letter.
Downloading a PDF works for every layout. Print the Dahle PDF directly from a PDF viewer.
For sending a batch to the Mac station, the station must support the batch's
paper size and be configured for the exact stock and layout in the rear feeder. If the station's
size or preset changes, queued batches wait for their matching paper and layout. See the
[Mac paper setup](../companion/mac/README.md#configure-without-printing) for the local settings.

Prepare checks the Mac's online and stock status while the page is visible, even when the
queue is idle. Open **Batches** or choose **Refresh batches** to load history. While that view
is visible, a compact status check refreshes rows with changed progress or outcomes.

Clear **Include Cameo registration marks** for hand cutting or a die cutter. The generated
fronts and backs keep the same card positions, paper size, and thin sheet labels. Leave
the option on for Cameo Print & Cut.

Both Dahle layouts offer **Include strip cut lines and R3 corner guides**, on by
default, in Prepare, alternate layout review, and the Dahle one-sheet proof. Use
the four thin lime guides to cut 91 mm strips at the full sheet width. Frame the front
of a card in the R3 die and nudge the strip in both directions until lime peeks through.
Center it between those positions with all four arcs hidden. Check this cue on a proof
with your die. [Marked proof instructions](DAHLE_A4_PUNCH.md#one-proof-before-a-batch)

For foil stock, choose **Rainbow foil** or **Surge foil** under **Artwork color**
in a Dahle review. The choice adjusts front artwork and is printed on the batch
label. Each PDF uses the selected paper geometry. Compare a test sheet with
the Standard artwork on the same stock. [Foil stock proof](DAHLE_A4_PUNCH.md#foil-stock)

If small white text fills in on dark card areas, select **Thicken white text** on that card
in a Dahle review, or choose a boost for every card under **Small white text**. It thickens
that text on Scryfall images and leaves saved MPC artwork and complete meld results unchanged.
The review marks cards with unusually thin white text. Compare a test sheet with
**Standard** on the same paper and printer settings first. [Small white text](DAHLE_A4_PUNCH.md#small-white-text)

With companion 2.56.0+, entering the print queue also posts **Print job queued** to the
connected Discord channel, with the requester, saved batch label, card count, queue time
and batch ID. All mentions are disabled. It confirms CLC accepted the job, even while
another batch is printing, and does not mean Epson has started. PDF-only generation,
repeated queue requests and later saved-back requests do not create another announcement.
The Mac delivers through its regular heartbeat; an offline Mac delays pending notices.
No historical queue entries are backfilled, and delivery failures do not change printing.

Jobs can include `fronts.pdf` for front-only sheets and one-sheet double-faced
packets such as `double-faced-001.pdf` and `double-faced-002.pdf`. A packet holds up to
one sheet’s worth of cards for its layout. Page 1 contains fronts and page 2 matching backs. It reports its
packet number/count, printed label, sheets, pages and copies. A job
fails if required artwork or a face is missing; it never publishes a partial batch PDF.
Errors and previous batches remain visible after reloading. Downloads include the exact
batch manifest. **Remove PDFs** releases storage while retaining the batch record.

### Print all fronts now and the numbered backs later

New batches with double-sided cards offer two downloads in **Batches** for standard
US Letter, Crowned A4 portrait and Dahle layouts. Double-sided tokens use the same workflow. Save both files
if you plan to print the backs after the batch's online retention period.

1. Print the PDF containing **all fronts** as one job. Use **Actual size / 100%**,
   **2-Sided Printing Off** and **Reverse Order On** in the Epson driver. Leave
   reverse page order off in the PDF viewer. The sheets that need backs come out
   first, starting with **Back 1/N**, and dry while the remaining fronts print.
2. When the fronts are dry, gather only the numbered sheets from that batch.
   For portrait cards, turn the stack over like a book and reload the rear feeder
   blank side up, the same short edge first. For standard Letter, use its usual
   refeed orientation. Place **Back 1/N** where the printer will
   pick it up first, followed by **Back 2/N**, through **Back N/N**.
3. Print the PDF containing **matching backs** as one job with the same settings.
   For three back sheets, the PDF viewer shows 3, 2, 1. The driver reverses that
   order and prints 1, 2, 3, matching the numbered fronts in the feeder. Single-sided
   cards that shared a numbered sheet have blank slots on the back.

The printed batch ID and sheet number match the two sides. Letter Dahle uses its
side margin to keep the labels clear of the cards. Single-sided batches already
have one fronts download. Earlier saved batches retain their original packet
downloads. To make numbered downloads from a saved batch, regenerate it using a
current layout. The Mac station continues to match and confirm each
physical back pass using its original packet.

On a saved batch, choose **Regenerate with another layout** for a tracked deck or a
standalone list. The new review uses the original quantities, printings and paired artwork.
Choose the paper preset and registration marks, where supported, then check the front and
back sheet counts. CLC verifies each face against the original manifest. It can recover
expired artwork from retained copies or the frozen provider references when the bytes match.
If a face cannot be recovered, the review identifies the card and blocks PDF generation.

The result has its own batch ID and a link to the source. The source files, receipts, saved
backs and usable-copy confirmation stay with the source batch. Use **Retry same layout
request** after an uncertain response to retrieve the same result. To print a compatible
layout from the Mac, use its separate queue action after the PDFs are ready. Download Dahle
PDFs and print them from a PDF viewer at Actual Size.

Printing does not advance the paper-deck marker or declare cards assembled. The household
handles drying, lamination and cutting outside CLC; drying tracking is explicitly excluded.

## Editing the proposed list

**Replace copies when the set or printing changes** defaults off: a printing swap does not automatically
request another copy. **Exclude basic lands** defaults on in both workflows. Uncheck it
to print basics, including basic lands entered as extra cards.

After review, remove any proposed card you already have on hand, restore removed cards,
or add extra card-list lines with quantities. Review the revised selection before creating
the batch so artwork, copy counts and DFC packet totals reflect the final order. The edits
are part of the frozen plan and its hash; they never edit the source deck or snapshot.
The final selection still has the 250-copy limit, complete artwork validation, ownership
checks and ManaSync pending-proxy review. An unresolved creation locks these edits until
the original request is recovered.

Search, side/ownership filters and sorting operate on the reviewed artwork view. They
do not remove cards from the print order; use the explicit removal control for that.
The visible missing-card shopping list requests one original per logical card, deduplicated
across printings. Copy it or open the prepared list in Mana Pool to choose printings and
review pricing. Originals already owned or incoming are excluded. A disconnected or failed
ownership lookup stays unknown and cannot produce a missing-card claim. Shopping never
submits a purchase or changes physical print quantities.

## Physical copies and artwork

Use **Pick art** on a reviewed card to browse its Scryfall printings, including both faces
when applicable. Pick the printings you want across multiple cards, then choose **Review
updated list** once. For a card in the current saved deck version, **Also save to this deck**
is selected by default. The review saves those choices together in one deck version,
retaining quantities, card sections and finishes. If another edit saved a newer version
while you were picking, review the current list before trying again. If snapshot retention
removed the version used for comparison, choose another earlier version.

An artwork choice made on an extra-only row follows those extra copies. A choice made
on a deck-only row follows those deck copies. A row that already combines both applies
the choice to both quantities shown in review. When you switch print scopes, the extra
copies keep their choice and the newly loaded deck copies use their snapshot.

Clear **Also save to this deck** for a batch-only choice. Standalone lists, older deck
versions and cards added only to the print order use batch-only choices. **Use original
art** clears a batch override. In a saved-MPC plan, explicitly overridden cards use
the chosen Scryfall printing. The saved MPC selections remain on the deck. Refresh the
print review before generating PDFs.

The server accepts a Scryfall ID, verifies that it belongs to the requested logical card,
and resolves its required faces itself. Client image URLs are never authoritative. The
exact chosen ID and both face URLs are included in the plan hash and immutable manifest.
Double-sided grouping and sheet counts are calculated from the refreshed selections.

The planner aggregates included zones before calculating positive quantity differences.
A two-to-five increase prints three copies; removals print none. Commanders are already in
the mainboard and are counted once. Set/collector changes can request replacement copies,
or the player can keep existing playable copies. Finish-only changes never request another
proxy. Full/front DFC names and accented aliases match; missing printing metadata does not
by itself establish a different physical card.

Choose **Scryfall** for the snapshot's printings, or **Saved MPC artwork**. In the MPC
artwork overlay, **Save art for home PDFs** freezes current matched defaults, custom choices
and back faces while retaining saved art from other snapshots. Saved-MPC preparation
requires every selected front and required back; it does not silently fall back to a new
search result or Scryfall artwork. Scryfall determines the required face pairing even when
MPC provides the pixels. Name-only snapshot entries use Scryfall's resolved printing;
record exact set/collector metadata when a particular printing matters.

Tracked-deck MPC saves and resets check a durable server revision. A stale save returns
a conflict instead of overwriting another tab or device. The overlay retains the local
draft, including a pending reset, and offers the saved choices or an explicit replacement
with the local choices. Reopening a pending draft requires review rather than an automatic
save. Draft caches are account/deck scoped, with separate tab recovery so another tab's
successful save cannot erase a pending draft. Browser storage must be available for recovery
after closing/reloading; the overlay warns when storage fails, so keep it open until the
draft is resolved. A failed initial read cannot establish a safe save revision. Unversioned old tabs
must reload before saving; there is no unconditional-write fallback. These checks do not
rewrite artwork frozen in existing plans, jobs or PDFs.

Archidekt URL imports and newly added tracked copies use the Archidekt set and
collector number and the exact Scryfall printing ID when available. A missing collector number can be recovered from that ID. An unverified printing stops refresh and identifies the affected card. Maybeboard and Considering cards are excluded before validating their finishes. **Check for updates** and **Refresh all** also apply the current
Archidekt set, collector number and finish to matching saved copies. Background checks
update retained copies when their printing or finish changes on Archidekt. The default Scryfall source resolves the exact printing, including
paired DFC faces. An unavailable exact printing blocks preparation. A reviewed **Pick art**
override takes precedence.

The selected snapshot is the source of that identity. DeckCheck provides names and
quantities, so a later saved DeckCheck/plain-text import carries forward prior snapshot
metadata where possible and resolves newly added cards through Scryfall. Printing does
not fetch current Archidekt choices to replace that snapshot's art. A changed Archidekt
lineup becomes a separate digital snapshot. In changes mode, an art-only swap requests
replacement copies only when **Replace copies when the set or printing changes** is enabled.

The preview includes a plan hash covering resolved printing IDs, face URLs and saved MPC
identifiers. For a reviewed Scryfall face, the image cache also checks the printing ID,
front or back face, and full image URL so an older scan cannot replace the reviewed art.
Creating a job revalidates those selections and pins source/target IDs,
complete deck texts and the reviewed faces; a changed preview is rejected. Generation uses
the pinned selections without performing another artwork lookup. A thumbnail transport
failure can be retried separately; source download failures still stop PDF publication. An idempotency key identifies a
request retry. The browser saves the creation request per account and deck before
sending it. If the result is uncertain, options stay locked across reloads and **Retry
same batch request** retrieves or finishes that request. A deliberate reprint after
resolution creates a new request. Later snapshot pruning or art
edits cannot rewrite a job. The manifest records input image identities/hashes, dimensions
and profile presence, copy/slot placement, recipe, generator revision/runtime, PDF hashes,
page counts and timestamps. Station steps separately record submission and spooler outcomes.

CLC does not infer available physical inventory from a snapshot difference. Real cards,
purchases, proxy counts and deck allocations belong to
[ManaSync](MANASYNC_BRIDGE.md). Its optional bridge checks ownership for the reviewed print list, provides a Mana Pool
link for missing originals, and also offers ownership in Cards. One original of any
printing covers unlimited proxy copies across decks. Incoming originals prevent duplicate
buying, proxies do not establish original ownership, and unknown lookup results remain
unknown. Shopping requests one original per missing logical card, deduplicated across
printings. The print list remains
the user's selection; inventory never silently removes copies or prevents a deliberate
reprint. Once the original batch’s immutable PDFs are prepared, CLC sends its planned copies
and exact front/back artwork to **ManaSync → Proxy binder → Pending prints**. These plans are
excluded from available inventory. Confirm usable quantities or dismiss failed/cancelled
copies in ManaSync or CLC's **Confirm usable copies** panel. A partial confirmation leaves
the remainder pending; each decision updates both apps. Simultaneous decisions check the
same server revision before changing inventory. Disconnected batches retain their artwork
and wait for the connection. The native spooler state remains separate from this quantity review.

## Household recipe

The exact supplied Adobe and Epson settings, paper details and historical PDF measurements
are preserved in [HOUSEHOLD_PRINT_RECIPE.md](HOUSEHOLD_PRINT_RECIPE.md).

- Epson ET-8550, **Rear Paper Feeder**; Uinkit double-sided glossy Letter paper,
  200 gsm / 54 lb, listed as 9.5 mil.
- Silhouette Cameo 5 Alpha; approved **v6** layout with **three registration marks**.
  Adoption of v6 does not select four marks or prove the installed cutting template.
- Standard 63 × 88 mm cards, landscape Letter, **600 PPI**, quality **100**, crop **1 mm**,
  skipped zero-based slot **4**: seven cards per eight-position sheet.
- Front-only sheets use `--only_fronts`. Sheets with DFCs use an invocation without that flag,
  with paired filenames for those cards and no generic back. The current upstream fit mode is explicitly
  `stretch`, matching the earlier omitted default. Ordinary sheets carry the job and sheet
  number. DFC sheets carry `CLC <first-eight-job-ID-characters> DFC <packet>/<total>`
  and a **REFEED FOR BACK** tag on the front. This tag sits outside the cards and
  registration marks. Card positions, registration marks and crop are unchanged.

**Crowned A4 · Portrait 3×3** uses portrait 210 × 297 mm and nine standard cards per full
sheet. Use the matching [A4 standard borderless v2 Cameo file](https://github.com/Alan-Cha/silhouette-card-maker/blob/0da09b729814aa5aafde024b5a6059624fa87951/cutting_templates/borderless/a4-standard-borderless-v2.studio3).
The Epson prints at actual size with expansion off. Its Rear Paper Feeder and Thick
Paper and Envelopes settings apply to both sides. Test registration and cut settings
on the resin-coated stock before committing a batch.

### Crowned A4 Portrait 3×2

Choose **Crowned A4 · Portrait 3×2** for six upright cards in the top two rows of
portrait A4 (210 × 297 mm). The bottom row has no cards. With Cameo registration marks
enabled, all three marks are printed. The Mac prints both passes at actual size using the Rear Paper Feeder,
Thick Paper and Envelopes on, Bidirectional Printing off, expansion off and automatic
duplex off. Set the Mac to the matching 3×2 preset for fronts and saved backs.

Import the [six-position DXF](../public/print-templates/crowned-a4-portrait-six-v1.dxf)
into Silhouette Studio using the [setup instructions](../public/print-templates/crowned-a4-portrait-six-v1-setup.txt).
Check registration, cut alignment and the portrait long-edge flip on one test sheet.
For the back pass, let the fronts dry fully and feed the same short edge first.

### Saved standard A4 batches

Saved standard A4 batches use landscape 297 × 210 mm and the upstream
[A4 v5 Studio cutting template](https://raw.githubusercontent.com/Alan-Cha/silhouette-card-maker/0da09b729814aa5aafde024b5a6059624fa87951/cutting_templates/a4-standard-v5.studio3).
This recipe fits seven standard cards per sheet at 600 PPI, with 1 mm crop and three
registration marks. Use the saved layout for downloads, queued jobs, backs and interrupted-pass recovery.

### Crowned A4 Landscape 2×4

Saved centered **Crowned A4 · Landscape 2×4** batches fit eight upright cards on landscape
A4 (297 × 210 mm), using all eight slots from Silhouette Card Maker’s standard `--paper_size a4`
layout. The Mac companion 2.59.1+ sends both passes at actual size with the standard Rear
Paper Feeder, Thick Paper and Envelopes on, Bidirectional Printing off, expansion off and
automatic duplex off. This layout is available for saved batches only.

Open the [Silhouette Card Maker A4 v5 Studio file](https://raw.githubusercontent.com/Alan-Cha/silhouette-card-maker/0da09b729814aa5aafde024b5a6059624fa87951/cutting_templates/a4-standard-v5.studio3)
for its saved page and marks. The [centered DXF](../public/print-templates/crowned-a4-landscape-v2.dxf)
is available for importing the eight cut paths by themselves. Set Studio to A4 landscape
with a 12 × 12 inch mat. If the DXF imports at another scale or position, group the paths
and set the group to 255.778 × 177.207 mm at X 20.659 mm and Y 16.425 mm from the
page’s top-left. Use three registration marks, square at top left, 10 mm insets,
9.4 mm length and 1 mm thickness. Check all eight positions on plain A4 before cutting Crowned stock.

Saved batches from the earlier shifted layout use their original portrait PDF, print ticket
and cutter setup. Match the template to the saved batch. Each layout has its own physical
registration and manual refeed checks.

### Printed sheet identification

Every newly generated page carries the requester, the saved **Batch** label, its exact
sheet/packet identity, **FRONT** or **BACK**, the paper size and the generation date.
The date comes from the server's configured time zone when PDF generation starts.
Letter Dahle uses a side margin.
Other recipes place these labels in the top margin, including when registration marks
are off. Station recipes add **REFEED FOR BACK** to fronts with matching backs.
Longer lines use a smaller font to fit. The job freezes these values, so saved backs
still match their requester and labeled front sheets later.

The historical Windows command was:

```bash
python create_pdf.py --card_size standard --ppi 600 --quality 100 --paper_size letter --crop 1mm --skip 4 --only_fronts
```

Preserve the owner's 1 mm crop rather than applying an unrelated MPC bleed recommendation.
Mixed artwork still needs physical inspection: increasing output PPI cannot add missing
source detail, and a single crop setting does not guarantee every source's bleed is correct.

## Generator updates and offline operation

The container runs the actual [Silhouette Card Maker](https://github.com/Alan-Cha/silhouette-card-maker)
code. At startup it checks the latest upstream main in the background. Source, compatible
Python environments and binary wheels persist under `data/silhouette-card-maker/` in the
existing bind mount. Git fetches have bounded timeouts. A candidate must install its
headless dependencies, match the approved v6 geometry, and pass real ordinary/DFC PDF
smoke checks before `active.json` selects it atomically. Upstream licensing stays in its
source checkout. No printer driver runs in the container.

A failed fetch, dependency installation or validation preserves the last compatible
installation. Cached source and wheels can rebuild a compatible environment offline.
An offline first boot without a usable cache leaves PDFs unavailable and the web app
running. `PRINT_ENABLED=false` disables preparation; restart to retry a failed update.
A changed Python/CPU/platform may require new wheels and cannot be declared offline-ready
until compatibility is checked. Nginx also resolves external proxy hosts on demand so
unavailable external sites do not prevent local startup.

Each generation captures an immutable runtime. Unused versions/wheels can be pruned while
preserving the active, previous, in-use and retained job versions. The production runtime
uses Debian for ARM64/AMD64 binary-wheel compatibility. The inspected upstream reference
was `4d4aa73a95e93b09676c863a1861765863398c63`; it is not a permanent source pin.

A single worker invokes upstream once per sheet. For new jobs, each sheet fits seven
cards on Letter, nine on Crowned A4 Portrait 3×3 or six on Portrait 3×2. It merges front-only
sheets into one PDF and retains each sheet that needs a flip as its own two-page packet.
Each batch fills its own sheets.
Limits are 250 physical copies, 20 MiB per source image, 1 GiB per PDF and 2 GiB per retained
job, including staged sources. Saved MPC images are downloaded sequentially to disk with
a 1.5 GiB source limit; Scryfall acquisition retains its 256 MiB unique-image limit.
Output limits are checked before merging too. At least 2 GiB of container memory is
recommended; a 100-card synthetic stress test produced 15 pages / 881.5 MiB under that limit,
with roughly 911 MiB merger peak RSS. Real artwork size and host workloads vary.

An offline synthetic check on 2026-09-10 generated one ordinary card and eight DFCs with
the real cached upstream runtime: one ordinary page, then packets of seven and one copies
with two pages each. All five pages were rendered and visually reviewed. Pixel checks
confirmed every copy/slot, blank unused positions, back-row swapping and 180-degree back
rotation at the unchanged 792 × 612 point / 6600 × 5100 pixel geometry. Labels were readable
outside the cards and three registration marks. This was software PDF validation; no paper
was printed, and it does not complete the physical cutting or duplex proof.

## Double-faced packets and flip alerts

For mixed jobs prepared in CLC **2.59.0+**, group the double-sided cards onto the first
sheets printed. Single-sided cards fill any open slots there, and any overflow prints
afterward. For example, eight singles and one double-sided card fit on one Crowned A4
Portrait 3×3 sheet, while Portrait 3×2 fits five singles and one double-sided card.
Page 2 of that packet prints only the matching reverse face, aligned to its front
position. Look for **REFEED FOR BACK** on the front margin beside the batch and packet identifiers.
A mixed batch can be downloaded or queued before updating the companion. The station
claims it after the companion advertises mixed-sheet support (2.59.0+). Previously
prepared batches keep their original PDFs and sequencing.

Companion **2.55.0+** finishes the batch's fronts on blank paper before awaiting any flip.
Matching back passes are parked in durable
`backs_pending` state under **Print → Printer → Backs for later**. Other queued front jobs
continue without an operator flip. The list keeps each job name, requester, full batch ID,
packet label/count and front-completion time. Save the physical sheets by their printed
`CLC <job-short-ID> DFC x/y` identity. Unfinished backs and their immutable PDFs remain
stored across restarts and beyond the normal 24-hour artifact expiry, until completed or
canceled. They still consume the shared disk quota.

When ready—even on another day—select the batch's paper size on the Mac station, then
choose **Prepare this packet’s backs**. This selects one
exact job/artifact; it does not say paper is loaded and does not submit any backs. Keep
blank paper in the rear feeder while the Mac finishes current work and reserves the
printer. Once the selected packet becomes **Waiting for flip and reload**, match its
printed label, let the front dry, remove unused blank paper, and reload the entire matching sheet in the physically
verified orientation. Check the matching-paper acknowledgement, then choose **Confirm and
print this packet’s backs**. Page 2 runs as a separate one-sided pass; automatic duplex
remains disabled.

For Crowned A4, let the front dry fully before reloading. Verify the portrait long-edge
flip on one sheet before printing the rest of a batch. For Portrait 3×2, feed the same
short edge first on both passes. For saved centered Landscape batches, use the standard A4
refeed direction after a one-sheet alignment check. Older shifted sheets marked
**FEED THIS EDGE FIRST** use that marked short edge for both passes. Crowned recommends
an overnight cure in a dry room after printing and before cutting or sleeving.

When the backs finish, the station enters `awaiting_paper_reset`. Remove the finished
sheet and any other printed/flipped paper from the rear feeder, load blank paper, check
the paper-clearance acknowledgement and choose **Confirm blank paper is ready**. Only
then can front work resume or another back packet be selected. The acknowledgement applies to
that exact back completion or cancellation: a later packet or cancellation requires a
fresh paper check, even when it belongs to the same job. The reservation protects
CLC submissions; other applications can still print, so keep the Epson queue dedicated
while handling reloaded paper. Pausing never hides a pending reload/reset and a reload
confirmation cannot override pause. Opening or dismissing a notification never submits,
resumes or cancels a print.

Previously claimed jobs retain their saved original front/back sequence. Upgrading does
not reorder an active job or replace any PDFs. Those legacy jobs can still hold the queue
at their original flip step until completed or canceled.

Local Mac notifications and their **Glass** sound default on. The private Mac configuration
accepts JSON booleans `refeed_notifications` and `refeed_sound` (both default `true`), plus
legacy `refeed_discord_webhook_url` and `refeed_discord_user_id` strings (both default
empty). Administrators can now connect Discord in **Print → Printer → Discord printer alerts**, enter a canonical channel webhook and optional user ID, and save. The
panel shows pending delivery until the Mac acknowledges the settings. **Send test** uses
the acknowledged revision; **Disconnect** disables delivery even if legacy local config
contains a webhook. Both require a companion advertising Discord support.

The browser sends credentials once over the authenticated connection and keeps only the
request UUID for uncertain-request recovery. The server encrypts the pending webhook with
a private key beside the database and removes the ciphertext after settlement or expiry.
The Mac stores the active destination privately in its ledger; status and receipts never
return its URL. From companion 2.54.0, only alerts that need operator help may mention the
configured user; completion and explicit test messages never directly mention anyone.
No real destination or test message is created by installing this feature.
See the [Mac alert setup](../companion/mac/README.md#flip-alerts).

Notification permission, Focus or sound settings can suppress a Mac alert. Each configured
channel is attempted once per selected waiting packet or paper-clearance event; ambiguous or failed delivery is logged
without automatically retrying. Alert failure is nonfatal and cannot authorize backs:
the durable wait remains visible in CLC, even while paused. Merely saving backs for later does not request a flip or hold front printing.

Existing PDFs and manifests are immutable. A legacy `double-faced.pdf` may contain several
front/back page pairs and lack the job label above. Inspect its PDF preview and all pages,
match the exact waiting job/packet ID and physical sheet count, and reload the complete
matching stack in its tested order. A new job is required to obtain the new packet layout.

## Job completion messages

Companion **2.54.0+** uses the configured Discord connection to announce a newly completed
job after all its required front and back passes have confirmed completion in the Mac
spooler. The message names the whole deck or standalone print job, includes its batch
identity and printer details, and does not directly mention the configured user. A
finished front pass or intermediate DFC packet is not a whole-job completion. Companion
**2.55.0+** separately announces all fronts finished with backs saved for later, without an
@mention. A selected back pass requests a personal mention when its reload or subsequent
blank-paper reset needs help. Canceled backs remain canceled and do not produce a false
all-faces-complete announcement. Existing
submitted passes can complete and be announced while new submissions are paused.

Completion describes the spooler result. It does not confirm usable cards, alignment,
drying, lamination or cutting readiness. Keep those physical checks separate. No historical
completion scan runs after an upgrade or Discord connection, so earlier finished jobs do
not produce a backlog of messages.

Delivery is best effort. The native ledger records an attempt before sending to prevent
duplicate attempts after a restart. Failed or ambiguous delivery is not automatically
retried and never changes printing state; a crash between saving the completed state and
attempting its message can leave that completion unannounced.

## Printer errors and queue visibility

Companion **2.53.0+** reads local CUPS printer attributes and the active CLC spooler pass
approximately once per minute. Paper empty/jam, stopped queues, reported connection/filter
failures and held/stopped/canceled/aborted passes produce a bounded Mac notification and,
when connected, a Discord message identifying the batch and pass. Two consecutive status
read failures produce a diagnostic alert. Low-supply warnings alone do not generate alerts;
unrecognized vendor warnings stay unconfirmed and never clear an existing error episode.
CLC cannot report a hardware condition the Epson driver/CUPS does not expose, or send a
local alert while the Mac is asleep/offline.

Companion **2.53.3+** separates known status from unrecognized/unavailable status and
reports informational advisories separately. The Printer overview shows the current
reason and any reminders beside the status; physical proof checks remain in Printer
settings. The exact Epson `com.epson.INKCHECKALERT_005-warning` code means to check the
physical ink tanks regularly, as documented in the installed ET-8550 driver's
`cupsIPPReason` mapping. It is an informational reminder, not an empty-ink report. A
simultaneous jam, stopped pass or other actual fault still takes priority. Other unknown
vendor codes remain unconfirmed; no broad Epson-warning exemption is applied. Older
companions' exact unknown-status summary also displays as unavailable, while their
existing fault reports remain actionable.

The native ledger reserves each channel's attempt before sending. Repeated observations,
restarts and ambiguous transport results do not resend that fault during the same episode.
A verified healthy observation rearms a later recurrence. Alert failure never changes
printing state. Existing notification/sound/managed Discord preferences apply to both
flip and error alerts; private webhook values never enter status or event messages.

**Print → Printer** is the household queue/control page. Administrators see all batches
across owners, deck snapshots and standalone lists, with pagination and status filtering.
Other signed-in users see their own batch history, even without physical-printer access. Waiting in CLC means the
PDF/job is saved and has not reached the spooler; Epson status identifies an actual pass
already submitted. Unselected saved backs release the front queue; selecting a back packet reserves a safe paper-handling window.
Owner links open the exact batch without overwriting a draft; summaries do not grant
access to another user's deck text or artifact URLs.

**Batch diagnostics** shows the current batch's saved failure or the Mac's latest reason
for holding its pass. Owners and administrators can open **Batch receipts** for that job
or from its batch history row to inspect recent print and recovery outcomes. The controls
use the current job, pass and paper state. If the Mac cannot confirm the exact submission,
inspect the Epson queue and the paper at the Mac before requesting a recovery.

Owners and administrators can **Cancel batch** to stop every unfinished pass, or
**Cancel only backs** to preserve front work while canceling unfinished backs. This never
undoes already printed output. Pending-only cancellations settle immediately. If affected
pages have entered submission, the Mac stops only their recorded Epson submission and
requires `awaiting_clearance`: remove partial/flipped paper and confirm blank paper before
releasing more front work. If Mac print history loses an acknowledged CUPS job, the owner
or an administrator can choose **Clear canceled batch with missing history** after the same
paper checks. The Mac checks the exact saved CUPS title and ID again. The clearance keeps
the original receipts and finishes only the pending cancellation. If a read fails or the
original submission has no acknowledged spooler ID, use the exact job title in Printer to
inspect the queue at the Mac. The station holds the reservation if the match remains
uncertain. Completed passes remain completed, canceled
passes remain canceled, and neither is automatically retried. A job whose fronts finish
but backs are canceled is shown as **Finished · backs canceled**, not as every face printed.
Preparing another batch remains available while earlier jobs wait or print.
Only concurrent PDF preparation and storage capacity are limited; queued jobs do not
consume the per-user preparation allowance. Unresolved submission requests keep their
original payload locked until receipt recovery, preventing duplicates.

Discord messages use **Proxy Balboa**. A factual headline leads the phone preview, then
a voice line and clearly labeled plain-language details follow. Companion **2.57.3**
native print webhooks use short sourced Rocky film excerpts with visible movie/speaker
attribution. Pools match readiness, success or setbacks; monitoring keeps its explicit
unknown-status explanation. Selection can vary between batches but stays stable for the
same event; delivery guards are unchanged.
Flip alerts include the printer, full batch ID, packet number/ID, printed label, physical
sheet count and exact reload action. Fault alerts retain the error and affected pass; tests
explicitly state that no printing is requested. Completion messages name the finished job
and report confirmed completion of all spooler passes. From companion 2.54.0, completion
and test messages never directly mention a user; personal mentions are reserved for
alerts that need help. Fronts-finished messages still state that backs are saved for later.
Deck/price webhooks and slash replies keep their existing wording; deck/price alerts preserve
their values and deck links. See [notification voice](NOTIFICATION_VOICE.md).
Native Mac messages remain plain.
The bot name and style do not change notification permissions or paper confirmation.

## Recovering after paper or printer errors

With companion **2.57.0+**, **Print → Printer** keeps an interrupted pass visible with
its batch, packet, exact Epson submission and recovery action. Fix the actual condition
on the printer and load the correct paper first. A paper-out notification does not cancel
a job, and dismissing it does not continue printing. The Mac checks known healthy device
status again before accepting recovery.

The batch owner or a CLC administrator can recover the pass. General household permission
to control the station does not authorize recovery of another user's batch.

With companion **2.57.1**, an idle, accepting Mac queue that retains only an old paper
fault can be checked against the physical printer. No jobs in that queue may still be active,
and the fresh device response must be idle, healthy and match the printer UUID saved in the
queue's DNS-SD address. This read-only fallback does not clear spooler history, enable a
paused queue or continue printing. Other faults, including driver/storage errors, and
unknown or mismatched device responses still block recovery. The normal paper and exact
pass confirmations below remain required.

Companion **2.57.2** first probes the Mac's fixed local CUPS socket with a read-only queue
check, letting its print service wake after a normal idle exit before health polling.
Failed reads remain **status unavailable** and preserve submission/completion receipts.
Idle read failures stay in CLC. Two consecutive failed checks while a physical pass with
a saved spooler ID is pending may send a deduplicated **Print status unavailable** alert
with the job/pass/ID and an operator mention. That monitoring alert does not establish a
physical fault or authorize a retry; confirmed paper, ink and stopped-queue alerts remain.

New CLC passes explicitly set `job-error-policy=stop-printer` and
`job-cancel-after=2147483647` seconds (about 68 years), rather than inheriting CUPS' default
three-hour watchdog. This positive override is limited to CLC's own job; global scheduler
settings and other applications' jobs are untouched. Explicit per-job zero is avoided:
Apple CUPS adds the supplied value to the current time when that attribute exists. See
[Apple CUPS scheduler](https://github.com/apple/cups/blob/v2.3.3/scheduler/job.c) and
[CUPS scheduler defaults](https://www.cups.org/doc/man-cupsd.conf.html).

- **The spooler still has the pass:** continue its original spooler ID. A held job can be
  released by its exact ID; a pending or processing job continues in place after the
  printer accepts paper. This does not submit another copy of the PDF.
- **The spooler canceled, aborted or stopped the pass:** inspect every printed sheet and
  its label. Select the **first unprinted physical sheet** from the order shown in CLC.
  The selection is an ordinal position in that order, not automatically a PDF page number.
  For example, if physical order is PDF pages `18, 17, 16, …, 1` and 18/17 printed fully,
  choose position **3**, which starts with PDF page 16. If nothing printed, choose 1.
  Check partial sheets too. The Mac must confirm a stopped attempt is terminal before
  creating the selected remaining-page attempt.
- **Interrupted backs:** match and reload only that packet's front sheet, then explicitly
  confirm the paper in CLC. A general “fixed” message cannot authorize another packet or
  substitute for this check. After backs finish, the existing blank-paper confirmation
  still applies.

Recovery keeps the original PDF, page labels, artwork, geometry, hash and local recipe.
Only the explicitly selected remaining pages receive a new attempt ID and unique CUPS
title. Old attempt/submission receipts remain available; repeated commands and lost replies
are reconciled without automatic duplicate printing. Printer page counters cannot establish
which physical sheets are usable. Missing, duplicate or conflicting CUPS history keeps
the pass blocked for reconciliation rather than assuming it is safe to repeat. Explicitly
canceled batches are not revived by this recovery action.

Recovery-capable companions advertise `printRecovery: true` when claiming work. Older
companions cannot claim jobs containing a recovery `attemptId`, and managed rollback
below 2.57.0 is blocked while an unresolved job contains a recovery attempt.

### Continue from Discord

Administrators can configure **Print → Printer → Discord printer commands**. A notification
webhook only sends messages; receiving commands requires a **Discord application** with
an Ed25519 public key and a public HTTPS CLC endpoint. The Mac still polls CLC outbound;
it does not expose a listener or share the Epson printer.

1. Open/create Proxy Balboa in the Discord Developer Portal. In CLC save its Application
   ID, public key, Discord server ID, printer channel ID and operator user ID. This links
   that Discord operator to the current active CLC administrator account.
2. Set the application's **Interactions Endpoint URL** to the URL shown by CLC,
   normally `https://your-clc-host/api/discord/interactions`. Set `APP_URL` to CLC's public
   HTTPS origin. Save CLC's application settings before Discord verifies the endpoint.
3. Install the application into the selected Discord server using CLC's link. Register
   `/proxy` using a one-time bot token from the application's Bot page. The token is used
   for registration only and then discarded, not saved as a permanent server/Mac secret.
4. In the configured channel run `/proxy status` or `/proxy status batch:FULL-UUID`.
   Replies are private and do not mention anyone. Only the configured operator in that
   server/channel can control the printer; DMs and other users/channels are rejected.

After fixing the device and loading the correct paper, use
`/proxy continue batch:FULL-UUID`. For a canceled/stopped front pass also provide
`sheet:N`, the first unprinted position in the physical order reported by status.
This is an explicit paper-ready confirmation. A retained pass must omit `sheet` so it
continues its original submission. Back-side recovery directs the operator to CLC for
the matching-front reload check. The response confirms a queued control request; check
status/Recent requests for the Mac's result before assuming printing resumed or repeating
an uncertain request. Recovery never unpauses a deliberately paused station.
Sheet positions are relative to the **current interrupted attempt**, which may already
contain only a remainder from an earlier recovery. If the Mac queue itself is paused,
inspect and resume that queue on the Mac first; recovery does not enable a whole queue
that could also contain another application's job.

CLC verifies the timestamp and signature over the exact raw request before parsing,
checks the application/server/channel/operator and current CLC administrator, and stores
durable interaction/command receipts. Replays cannot submit another attempt. Disconnect
commands in this panel independently of channel alert delivery. Changing/disconnecting
the command connection rejects its undelivered requests. Already delivered or running
controls may still finish; use the batch's explicit cancel controls to stop physical work.
The saved binding and administrator permission are rechecked before command delivery.
Automated tests use signed
fixtures and mocked transports; they do not send real Discord messages or print sheets.

## Queue, access and retention

PDF preparation and downloads require a user session and ownership. If the attachment
fails to start, the batch shows the error and how to retry or replace the file. The browser
shows PDF transfer progress in its downloads list. Open **One-sheet paper proof** in Prepare
to download a synthetic test sheet for a paper layout, including the Dahle punch layout.
Print at Actual Size, measure the 50 mm line and check the cut frame and bleed. Record
that check in the browser after inspecting the sheet. The record follows the exact
recipe, registration or alignment-mark setting and generator revision. The Mac uses its own local
physical checks for queue readiness. Physical queue access
requires a configured `PRINT_STATION_TOKEN` and either administrator status or a user ID in
`PRINT_ALLOWED_USER_IDS`. The station credential is separate from JWT sessions and grants
access only to authorized queued jobs and their reporting/download protocol. Rotate it on
both server and Mac. It does not permit editing decks or reading arbitrary users' data.

A native companion polls the station API and claims a job. It verifies downloaded hashes,
records local submission intent durably, gets server authorization for that pass, submits
to its fixed local queue, then reports the spooler ID. No request can supply shell commands,
executable paths or printer destinations. A durable station claim prevents interleaving;
lease expiry is not permission to repeat a physical submission. Interrupted or ambiguous
submissions require reconciliation rather than blind retry. The deferred workflow can request cancellation of an exact native submission; the
Mac uses its durable CUPS ID and requires physical paper clearance before releasing work.
Legacy or ambiguous submissions still require explicit Mac reconciliation.

The server checks each PDF's exact length and SHA-256 in a bounded background worker,
then rechecks the file and the job before authorizing a print transition. Routine station
polls renew the two-minute lease in its final minute. Submission intent, the spooler ID
and later outcomes still commit with their event receipts.

States distinguish preparing, ready, queued, claimed, submitting, submitted, awaiting
refeed, backs pending, paper reset, cancellation clearance, completed, uncertain, failed,
canceled and expired. “Completed” means confirmed
spooler completion, not proof that usable cards emerged or were cut and assembled.

If an unclaimed batch has a missing or damaged PDF and has no submission evidence, the
queue marks it failed and advances to the next eligible batch. Prepare a replacement batch
after inspecting the failure. A claimed or uncertain job and any saved backs keep their
receipts and state. Use the exact job's cancellation or paper-clearance controls before
moving past a blocked reservation or requested back packet.

Ready and terminal artifacts expire 24 hours after generation. Hourly cleanup removes eligible files.
Copies needed for generation or reconciliation stay protected. Queued, active, uncertain and
refeed-waiting, paper-reset and saved-back batches are protected without a waiting-time limit. Default retained-job storage is 10 GiB, configurable
with `PRINT_STORAGE_MAX_MB`; preparation reserves 5 GiB for the retained job plus temporary
sheet images and PDF parts. Remove old PDFs if that working space is unavailable. The manifest
and event history remain after artifact expiry. Resolve active station claims, requested back packets and physical submissions
before deleting an account. CLC commits account, job and receipt deletion together,
then removes the batch files and retained artwork. An interrupted file cleanup resumes
at startup or during the next retention check.

User endpoints under `/api/decks/:deckId` include `POST print-plan`, `POST/GET print-jobs`,
job status, `/queue`, `/cancel`, `/manifest` and `/artifacts/:artifactId`.
Standalone routes under `/api/print-lists` provide `POST /plan`, `GET/POST /jobs`, and the
same actions under `/jobs/:jobId`. Both job routes provide `POST /alternate-layout/preview`
and `POST /alternate-layout` on an owned source batch. Creation binds the review hash and
request key to the exact source manifest and chosen layout. Standalone requests carry `mode: "adhoc"`, `listName`
and `cardText`; their frozen `list` stores the name, full text and text hash, while public
previews omit the full text. Standalone jobs have a null `deckId`, `source` and `target`.
Comparison-backed standalone requests also carry `comparison: { beforeText, mode }`,
where mode is `changes` or `full`. Omit `comparison` for ordinary standalone lists.
Both modes accept `excludeBasicLands`, `excludedCards`, `additionalCardText` and
`printingOverrides: [{ selectionKey, scryfallId }]` alongside their existing options.
Overrides use stable original row keys and verified exact card IDs. Station endpoints
under `/api/print-station` are `/status`, `/claim`, and job status, reports and artifacts.
All are authenticated; PDF bytes are streamed without nginx disk buffering. See
[OPERATIONS.md](OPERATIONS.md) and [SECURITY.md](../SECURITY.md) for deployment details.
The station claim accepts a bounded `maxArtifacts` capability (1–43, default eight for
older clients). An oversized waiting job remains queued and reports an upgrade requirement
before a fresh claim; existing physical submissions must still be reconciled.

## Mac color and manual duplex acceptance

The [Mac companion setup guide](../companion/mac/README.md) covers private configuration,
station credentials, read-only driver checks, a local dry run, foreground operation and an
optional start-at-login agent. It uses Python 3.9+ with no extra Python packages. The example
leaves both physical-proof flags off and requires the actual installed queue/options.
The managed package bundles Python, installs its own copy outside the checkout, and starts
paused at login. Its versioned installer/update/rollback workflow is described in that guide;
software updates preserve the local print ledger and cannot interrupt an unresolved batch.

The companion streams and verifies PDFs, maintains a durable local SQLite submission ledger,
and reconciles exact CUPS titles/job IDs before reporting outcomes. `status`, `pause`,
`unpause` and `resume JOB_ID` control operation. Manual `release JOB_ID --paper-cleared`
abandons an unresolved batch only after the operator has inspected and cleared its paper.
Use the recovery controls above to finish an interrupted pass without abandoning it;
`resume JOB_ID` remains the exact DFC reload control, not a generic retry of canceled pages.
Setup and dry-run commands do not print; `run` and `run --once` may submit authorized jobs.
The Mac must stay awake, with the user logged in when using the optional LaunchAgent.
Every pass explicitly requests the batch’s paper size and orientation at actual size.
The durable recipe fingerprint records fixed page settings through the active batch.

### Station management in CLC

The **Print → Printer** page (`#print-station`) shows the companion's most recent heartbeat,
printer checks, active batch, proof flags, version, recent events and control receipts.
Only administrators and authorized household print users can view/control it. Version
changes are administrator-only and available only for a managed installation.

The Mac makes outbound authenticated heartbeat requests; no incoming Mac web service or
printer sharing is required. Heartbeats are live observations, not evidence that a page
printed. A station becomes offline after 20 seconds without a heartbeat, and server restart
starts offline until the next observation. Printer checks are cached for up to 60 seconds;
every actual pass still checks the configured queue before submission.

**Pause** stops new claims and submissions while existing spooler work continues.
**Confirm paper reload** is tied to the current job and back-pass artifact. It cannot
release a different batch or change print settings. Expiring commands carry durable IDs;
the Mac records a receipt atomically with local pause/refeed changes, so reconnects do not
repeat those actions. New physical submissions wait when the management connection is
unavailable. Existing passes continue through the original reconciliation logic.

The companion can run while its recipe is unverified to report setup health. By default,
it will not claim new jobs or print until local proof requirements pass. For deliberate
interface testing, the Mac's private configuration can set `allow_unverified_printing`
to the JSON boolean `true`. The dashboard displays **Test printing enabled** and retains
the actual proof results; ordinary and double-faced test jobs use the normal queue and
manual paper-reload sequence. This local opt-in does not unpause the station, create jobs,
or bypass printer/options checks, artifact verification or duplicate-submission protection.
Remote commands cannot change this setting. Turn it off after recording completed proofs.
Software updates and rollback require an idle local
ledger and preserve pause, configuration, PDFs and submission receipts. Uncertain outcomes
and manual DFC waits count as active batches, not idle time.

The Mac must be awake and use the actual Epson driver with explicitly tested local options.
The supplied Windows Adobe settings enable **Let printer determine colors**; Epson uses **EPSON
Vivid**, Ultra Premium Photo Paper Glossy, Best quality, rear feed and Actual Size. No
custom ICC profile is selected in the screenshots. The source PDF is untagged DeviceRGB.
The adapter preserves upstream's RGB composition without adding an ICC transform; the
manifest explicitly records that color was not normalized or assigned a printer profile.

Epson documents [EPSON Vivid on Mac](https://files.support.epson.com/docid/cpd5/cpd59879/source/printers/source/printing_software/mac_fy13/references/color_management_options_mac_fy13.html).
Its presence does not prove a Windows/Mac color match. Adobe GUI presets are not inherited
by `lp`; inspect the actual driver's options with [CUPS](https://www.cups.org/doc/options.html).
For a new or changed setup, keep manual Adobe printing available until the automated path
matches an accepted reference. The current household color/orientation comparison is accepted.
On this Mac, Reader 26.002.21901 forces Print As Image and disables Adobe's own color
controls. Its native Printer dialog still exposes EPSON Color Controls and the saved Vivid
preset. See the [verified Reader setup and comparison](HOUSEHOLD_PRINT_RECIPE.md#adobe-reader-on-the-mac--2026-09-09);
do not assume the Windows Adobe checkboxes can be reproduced on this Reader version.

Reference checks for new or changed setups (not a requirement to repeat working fronts):

1. The household Mac now has Epson driver 13.45, queue `EPSON_ET_8550_Series`, and the
   **CLC Uinkit 54lb - Fronts** preset. On another Mac, install/configure its queue first.
   See the [recorded Mac setup](HOUSEHOLD_PRINT_RECIPE.md#mac-installation-and-saved-preset--2026-09-09).
2. The owner accepted the Mac Adobe reference on 2026-09-09 after clearing nozzle clogs.
   Repeat this comparison if the reference driver, media or color settings change.
3. The owner accepted the corrected companion sheet on 2026-09-10 after 2.44.2 added
   explicit landscape. Preserve its recorded recipe and repeat the comparison if the
   renderer, source, quality, scaling or color settings change. This accepts visual
   color/orientation, not measured v6 cutting geometry.
4. When cutting with an unproven setup or after relevant geometry/settings changes, verify
   v6 cut geometry, registration/Studio settings and the 1 mm crop on actual stock.
5. When using an unproven manual duplex setup or changing it, separately check DFC front/back
   page order, flip direction, rotation and alignment.
   The supplied two-sided preset was visible but its settings were not opened.

DFC fronts and backs are separate spooler passes. Only an operator's flip/reload/resume
allows the back pass; other CLC batches wait meanwhile. The Mac does not inherit Windows
manual-duplex prompts. Confirm rear-feeder stack capacity for this stock. The named rear
paper feeder is distinct from Epson's one-sheet thick-media rear feed slot.
