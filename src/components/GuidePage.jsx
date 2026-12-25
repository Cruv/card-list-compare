import { useEffect, useState } from 'react';
import { DAHLE_A4_LAYOUT, DAHLE_LETTER_LAYOUT } from '../lib/printPaper';
import './GuidePage.css';

const SECTIONS = [
  { key: 'getting-started', label: 'Start here', component: GettingStarted },
  { key: 'compare', label: 'Compare lists', component: CompareLists },
  { key: 'decks', label: 'Decks and changes', component: Decks },
  { key: 'printing', label: 'Print cards', component: Printing },
  { key: 'dahle-punch', label: 'Cut with the Dahle', component: DahlePunch },
  { key: 'connections', label: 'Connect ManaSync', component: Connections },
  { key: 'account', label: 'Account and administration', component: Account },
  { key: 'reference', label: 'Formats and tools', component: Reference },
];
const LEGACY_TOPICS = {
  'deck-comparison': 'compare', 'importing-decks': 'reference', 'deck-library': 'decks',
  'deck-analytics': 'decks', 'proxy-printing': 'printing', 'export-formats': 'reference',
  recommendations: 'reference', faq: 'reference',
};
function topicFromHash() {
  const requested = window.location.hash.split('/')[1];
  const key = LEGACY_TOPICS[requested] || requested;
  return SECTIONS.some(section => section.key === key) ? key : 'getting-started';
}

function GettingStarted() {
  return <div className="guide-section">
    <h2>Start here</h2>
    <p>Choose a task. Compare works without an account; saved decks, connections and print batches require a login.</p>
    <div className="guide-task-links">
      <a href="#guide/compare"><strong>See what changed</strong><span>Compare two lists, copy the changes or print new copies.</span></a>
      <a href="#guide/decks"><strong>Keep a deck up to date</strong><span>Save versions and compare your paper deck with the latest list.</span></a>
      <a href="#guide/printing"><strong>Prepare a print batch</strong><span>Review artwork, make PDFs and follow the printer.</span></a>
      <a href="#guide/connections"><strong>Use your collection</strong><span>Connect ManaSync for ownership and missing originals.</span></a>
    </div>
    <h3>Find your way around</h3>
    <p>The main navigation is <strong>Compare</strong>, <strong>Decks</strong> and <strong>Print</strong>. Print has a new-list page and <strong>Printer</strong> controls. On a phone, <strong>More</strong> opens Connections, Guide and Account. Administration appears only for admins.</p>
    <h3>When you are offline</h3>
    <p>After an online visit finishes preparing the app, Compare and this Guide can reopen offline. Saved decks, URL imports, artwork, ownership and printing require a connection. A temporary connection failure preserves your login credential and saved print draft so you can reconnect.</p>
  </div>;
}

function CompareLists() {
  return <div className="guide-section">
    <h2>Compare lists</h2>
    <ol className="guide-steps">
      <li>Enter the older list in <strong>Before</strong> and the newer list in <strong>After</strong>. Paste text, choose <strong>Import URL</strong>, <strong>Load saved</strong> or <strong>Upload file</strong>.</li>
      <li>For paste, URL and file imports, check the accepted printings, skipped rows and change summary. Choose <strong>Apply import</strong> to load the list. <strong>Undo import</strong> brings back the previous text.</li>
      <li>Choose <strong>Compare Lists</strong>, or press <kbd className="guide-kbd">Ctrl+Enter</kbd> / <kbd className="guide-kbd">⌘+Enter</kbd>.</li>
      <li>Review added, removed, changed quantities and printing swaps, grouped by card type. Search narrows the visible results. Hover or open a card to inspect its artwork and printing.</li>
    </ol>
    <p>CLC keeps the text used for the displayed comparison. Editing either input does not change its exports or print request until you compare again. Exact set, collector number and foil details are preserved when supplied; unavailable exact artwork does not silently become another printing.</p>
    <h3>Copy, print or share the result</h3>
    <p><strong>Copy changes</strong> copies the changelog. <strong>Print cards</strong> opens a review of new copies. You can choose the full After list there. Open <strong>Export</strong> to copy other formats, download files or create a public comparison link with an optional expiry. Anyone with an active link can open it. To change expiry or revoke a link you created while signed in, open <strong>Account settings → My comparison links</strong>.</p>
    <p>The print handoff retains both compared lists. If you already have a print draft, choose whether to keep it or use the compared lists. The previous draft stays available for this Print visit. An unresolved batch-creation request must be recovered before another list replaces it.</p>
    <h3>Save a version</h3>
    <p>When signed in, use the input’s <strong>Save version</strong> panel. An unchanged URL import can use its provider name automatically. <strong>Load saved</strong> only loads a version; rename, delete, lock and paper-marker actions live in the deck’s <strong>Changes</strong> tab.</p>
    <p>See <a href="#guide/reference">Formats and tools</a> for supported imports and printing metadata.</p>
  </div>;
}

function Decks() {
  return <div className="guide-section">
    <h2>Decks and changes</h2>
    <p>Open <a href="#library">Decks</a> to find your saved decks. Search, tags, pins and owner groups help organize them. <strong>Add decks</strong> starts with untracked decks from your configured Archidekt accounts. Choose <strong>Track deck</strong> beside a list to save it and check for future updates. Add another account inside the dialog, or use <strong>Manage sources</strong> in the library to manage existing accounts.</p>
    <p>For commander research, open <strong>Add decks → EDHREC research</strong>. Enter a commander name for Bracket 3 (Upgraded) with an Expensive budget, or paste an EDHREC link to use its exact cohort. Add a theme to focus the results on a particular game plan. CLC ranks candidates across the full heatmap using inclusion, lift and sample size, then builds the library with the cohort’s mana and card roles in mind. Bracket 3 references allow up to three Game Changers across the full 100. Open the comparison to see which cards differ from EDHREC’s average. You can copy or save either list as a new manual deck.</p>
    <p>Expand a card group to see inclusion, lift and which cards made the selected list. Copy Top Cards and High Lift together, then copy the remaining candidates by type in blocks of up to 50.</p>
    <p><strong>Paste a list</strong> previews the pasted cards before loading the list into a named manual deck draft. With <strong>Import URL</strong>, review the fetched printings and skipped rows first. Archidekt, Moxfield and DeckCheck can then track the reviewed list for future updates. Other sites load a one-time list for you to name and save. If a linked source cannot supply a preview, you can track its URL and wait for the source.</p>
    <p>Your unfinished list stays in this browser for your account. An uncertain save keeps its original request: use <strong>Retry saved import</strong> to confirm the same deck. A successful import offers <strong>Open deck</strong>. There is no Before/After comparison step when adding a deck.</p>
    <p><strong>Shared cards</strong> compares overlap between your decks; it does not represent inventory. <strong>Alert history</strong> keeps deck-change and price alerts.</p>
    <h3>One workspace per deck</h3>
    <ul>
      <li><strong>Cards</strong> opens by default and shows the latest saved list. Open <strong>Insights &amp; prices</strong> for analysis, price checks/history and card suggestions. Use <strong>Export</strong> for text, images or TTS; <strong>MPCFill artwork</strong> opens artwork selection and its XML/ZIP downloads. <strong>Ownership &amp; shopping</strong> checks ManaSync without changing the print list.</li>
      <li><strong>Changes</strong> compares <strong>Paper to latest</strong>, the <strong>Latest update</strong>, or any Before/After versions. <strong>Version history</strong> has one row per saved version. <strong>View version</strong> opens its Cards and Changes. <strong>Options</strong> contains naming, protection, paper-marker and deletion actions. <strong>Updates to review</strong> holds source status and ManaSync proposals.</li>
      <li><strong>Print</strong> prepares a whole version or new copies between versions and keeps this deck’s batches together.</li>
      <li><strong>Settings</strong> contains automatic source checks, deck and price alerts, and public sharing. Commander names, tags, pinning and existing notes can be edited in the deck header from any tab.</li>
    </ul>
    <h3>Keep a useful version history</h3>
    <p>Open an older version’s <strong>Options</strong> and choose <strong>Restore as latest</strong> to save a new version with that list. Use <strong>Name version</strong> for recognizable names and <strong>Protect version</strong> to keep important ones from cleanup. The <strong>paper marker</strong> identifies the list your physical deck currently matches and protects that version from automatic pruning. Older unlocked versions without the paper marker can be pruned at the instance limit.</p>
    <h3>Check source updates and review proposals</h3>
    <p>Use <strong>Check for updates</strong> to bring in your Archidekt deck cover and the printings you selected there. An artwork change can create a new version even when the card names and quantities stay the same. Scheduled checks pick up changes on Archidekt. Earlier versions keep their printings for comparison and printing.</p>
    <p>Moxfield and DeckCheck can ask you to review a changed list when your saved deck has local edits or CLC has yet to establish a source baseline. Follow <strong>Updates need your review</strong> to compare the lists and choose which version to keep or how to merge them.</p>
    <p>ManaSync deck tokens can allow proposed edits. Open <strong>ManaSync proposals</strong> under Updates to review, inspect the before/after list and approve, revise or reject it. Approval and revision create a reviewed version; proposal drafts and uncertain requests retain their original identity for recovery. After a conflict, refresh and review the current base before deciding again.</p>
    <p>Shared decks are view-only and use the same <strong>Cards</strong> and <strong>Changes</strong> organization. Their history can open older saved cards; <strong>Back to latest</strong> returns to the current saved version. Printing copies the selected list into your own print workflow and does not edit the owner’s deck.</p>
    <h3>Insights and prices</h3>
    <p>The Cards view contains the current list estimate; the deck header does not repeat older saved prices. Charts summarize mana curve, color distribution and card types; comparisons include mana and color changes. <strong>Check prices</strong> shows selected-printing prices and a budget estimate, while <strong>Price history</strong> follows saved values. Deck Settings can notify you when value changes beyond your threshold. Price controls are shown only when pricing is enabled for this instance.</p>
    <p>Power estimates and card suggestions are aids for discussion, not a guarantee of a deck’s strength. Suggestions consider colors and strategy, with ramp, draw, removal, wipes, protection, lands and recursion. Commander ban and Game Changer badges highlight relevant cards.</p>
  </div>;
}

function Printing() {
  return <div className="guide-section">
    <h2>Print cards</h2>
    <p>Print has two destinations: <a href="#print-list">Print a card list</a> prepares a named standalone or comparison batch, and <a href="#print-station">Printer</a> brings batch history and printer controls together. You can also start from <strong>Print cards</strong> in a comparison or a saved deck’s <strong>Print</strong> tab. In each preparation workspace, <strong>Prepare</strong> holds your draft and review; <strong>Batches</strong> holds that account’s standalone batches or that deck’s batches. Switching between Prepare and Batches keeps your selections for this visit. Leaving Print, reloading or closing the tab clears the unfinished selection. A pending batch request can still be recovered. For a standalone list, choose <strong>Start new list</strong> to clear the draft or <strong>Clear extra cards</strong> to keep the source and remove its additions.</p>
    <ol className="guide-steps">
      <li><strong>Choose cards.</strong> Paste, upload or import a list. For a comparison, choose new copies or the full After list. For a tracked deck, choose the whole version or Before/After versions. Basic lands start excluded; sideboard inclusion and replacing copies for printing changes start off.</li>
      <li><strong>Review &amp; print.</strong> Choose Review print list. Check every quantity, printing and front/back preview. Open <strong>Edit selection</strong> to add extra cards, change options or restore removed suggestions. Use <strong>Pick art</strong> on any cards you want to change, then choose <strong>Review updated list</strong> once to apply them together. <strong>Also save to this deck</strong> saves eligible choices to the tracked deck. Clear the checkbox for a batch-only choice.</li>
      <li><strong>Paper and printing.</strong> Choose US Letter, a Crowned A4 portrait layout or <a href="#guide/dahle-punch">a Dahle strip layout</a> in the print review. <strong>Save as default</strong> remembers the choice in this browser. Each batch keeps its preset for fronts and backs. Use <strong>Generate PDFs</strong> to download or <strong>Generate &amp; print</strong> when the Mac is set up for that paper and layout. Follow the batch under Batches or on Printer.</li>
    </ol>
    <p>Artwork can use exact Scryfall printings or saved MPC artwork. Choose <strong>Save art for home PDFs</strong> in MPCFill artwork before selecting it as the source. Missing or unusable required faces must be resolved before generation. For meld cards such as Gisela and Bruna, each front gets the complete meld result on its back at normal card size. When the cards meld, turn them over and stack them with the result showing.</p>
    <p><strong>Card entries</strong> and <strong>physical copies</strong> are different: one entry for 10 Plains represents 10 copies. Review shows the source counts, copies already covered by a comparison baseline, excluded basic lands and manual removals so you can explain the final total.</p>
    <p>For Crowned 313 gsm stock, Portrait 3×3 fits nine cards per sheet. Both Crowned A4 portrait layouts keep each card’s short edge parallel to the sheet’s 210 mm edge. Let fronts dry fully and use the refeed direction verified for that layout.</p>
    <p>Crowned A4 · Portrait 3×2 prints six cards in the top two rows and keeps the bottom row free of cards. Import the <a href="/print-templates/crowned-a4-portrait-six-v1.dxf" download>Portrait 3×2 cut paths</a> into Silhouette Studio and follow the <a href="/print-templates/crowned-a4-portrait-six-v1-setup.txt" download>Portrait 3×2 setup instructions</a>. For backs, let fronts dry fully, verify the portrait long-edge flip on a test sheet and feed the same short edge first.</p>
    <h3>Print tokens</h3>
    <p>Choose <strong>Add tokens</strong> when preparing a deck or a standalone print list. Select individual printings or use <strong>Select all shown</strong>. Each starts at one copy. <strong>Print tokens double-sided</strong> pairs different tokens, such as Treasure and Vampire, on one card. Review the pairs to swap sides or choose another back. To print just the tokens for a saved deck, open its Print tab and select <strong>Tokens only</strong> under <strong>What to print</strong>.</p>
    <h3>Edit a selection without losing track</h3>
    <p>Pasting or importing a replacement source list detaches an earlier comparison baseline and uses the whole replacement list. A deliberate Print cards handoff keeps the captured Before and After pair. Remove suggested copies, add extra card text and review again. Editing the source, quantities, options or artwork makes the previous review stale and disables generation and its buy list until refreshed. Search and <strong>Filters &amp; sort</strong> only change the view: hidden cards still belong to the PDF batch.</p>
    <p>With ManaSync connected, filter by ownership to find missing originals. <strong>Buy missing originals</strong> can copy the missing cards in the current view or open a Mana Pool review. CLC asks for one original per card, regardless of the number of proxy copies. Incoming originals count as owned; unavailable ownership stays Unknown. Opening a shopping review does not place an order.</p>
    <h3>Follow waiting and completed batches</h3>
    <p><strong>Printer → Print batches</strong> includes saved PDFs, preparation, waiting jobs, submitted passes and finished history from both decks and standalone lists. Admins can see all owners’ batches; other signed-in users see their own. Filter by status, choose Printer order or Newest first, and load more history as needed. Viewing a summary does not grant access to another owner’s private deck or PDF downloads.</p>
    <p><strong>Waiting in CLC</strong> means the batch is saved here and has not been sent to Epson. <strong>In the Epson queue</strong> identifies a pass already submitted to the Mac spooler. All front images finish first. Double-faced backs stay in Backs for later while other front jobs continue. Spooler completed is a receipt, not approval of the physical output.</p>
    <p>Owners and admins can choose <strong>Cancel batch</strong> to stop remaining fronts and backs, or <strong>Cancel only backs</strong> to keep the fronts. Cancellation never undoes paper already printed. If an affected pass is active, wait for the Mac to stop that exact submission, clear its paper and confirm that only blank paper is in the rear feeder. A cancellation you request stays canceled. Printer interruptions have a separate recovery control.</p>
    <p>You can prepare another list while earlier batches wait or print. Queued batches do not use the preparation allowance: each account can have two batches preparing PDFs, subject to shared preparation capacity and available storage. An unresolved request still needs its original receipt recovered before that draft is replaced; an uncertain printer submission needs reconciliation before further physical passes.</p>
    <h3>Retrieve the swaps from an earlier batch</h3>
    <p>In <strong>Printer → Print batches</strong>, choose <strong>View batch</strong>, then open <strong>Card swaps</strong>. A batch made from two lists or snapshots keeps the card names and quantities that went in and out, even after its PDFs expire. Check the extra copies in the batch and any incoming cards you need to supply separately. Choose <strong>Copy for Discord</strong> to share the list. Longer lists have a copy button for each message.</p>
    <h3>Recover an interrupted request</h3>
    <p>Generation captures a fixed plan, artwork and quantities. If creating the batch times out, choose <strong>Retry same request</strong> to recover it, including after a reload. Do not start another batch to recover the same submission. Batch details show errors and available downloads; a spooler receipt alone does not prove usable cards.</p>
    <h3>Use a different layout for a saved batch</h3>
    <p>In <strong>Batches</strong>, choose <strong>Regenerate with another layout</strong>. Pick a preset and review the new sheet counts. CLC checks that it can recover the exact original front and back artwork. The new batch starts with PDFs ready to download once generation finishes. Use <strong>Send to Mac</strong> separately for a compatible layout, and keep usable-copy confirmations with the original batch.</p>
    <h3>Continue after paper runs out or a printer error</h3>
    <p>With companion 2.57.0 or newer, new CLC submissions avoid the Mac’s usual three-hour cancellation timeout while waiting for paper. Fix the reported problem, then open <strong>Printer</strong>. <strong>Continue printer job</strong> checks and continues the existing spooler job. CLC never starts another copy automatically after an uncertain result.</p>
    <p>If the spooler already stopped or canceled the pass, use <strong>Print the remaining sheets</strong>. Count the complete sheets from this interrupted attempt, discard incomplete output and choose the first sheet still needed <strong>in print order</strong>. After one complete sheet during that attempt, choose sheet 2. The picker shows its matching PDF page because print order can be reversed. Confirm the paper is ready and choose <strong>Print remaining sheets</strong>. The saved PDF and earlier receipts stay attached to the same batch.</p>
    <p>Companion 2.57.1 or newer can verify the Epson directly when the Mac retains an old paper error after a canceled job. It must match the configured printer and report ready; a stopped queue, active print pass or other printer fault still blocks recovery.</p>
    <p>Recovering a back pass also requires matching its batch and packet label and reloading only the corresponding front sheets in the verified order. Unknown, conflicting or changed spooler status blocks recovery for review. Requests expire if the Mac does not acknowledge them; refresh the status before trying again.</p>
    <h3>Double-faced sheets: print backs whenever you are ready</h3>
    <p>For a batch with numbered stack downloads, choose <strong>Download fronts PDF</strong> in Batches. In the PDF viewer, print all pages in normal order at Actual Size (100%). In Epson Properties, enable <strong>Reverse Order</strong> and set <strong>2-Sided Printing</strong> to Off. The sheets marked <strong>SAVE FOR BACK</strong> come out first.</p>
    <p>When those sheets are dry, choose <strong>Download backs PDF</strong>. Turn the numbered sheets from that batch over following its refeed diagram and reload them blank side up, with the same short edge entering first. Load them so the feeder takes Back 1 first, then Back 2 and so on. Print the entire backs PDF with the same settings. Individual packet PDFs are under <strong>Batch details and options</strong>.</p>
    <p>With companion 2.55.0 or newer, new jobs print every front first and save unfinished backs under <strong>Printer → Backs for later</strong>. Other front jobs continue. Keep the labeled sheets together by job; the batch and packet identity connect each sheet to its matching back. Saved backs survive restarts and remain available on another day until completed or canceled.</p>
    <p>With CLC and companion 2.59.0 or newer, mixed batches print the sheets with double-sided cards first and fill their open slots with single-sided cards. Set aside the sheets marked <strong>REFEED FOR BACK</strong>. Their reverse pass prints only the matching double-sided cards’ backs.</p>
    <p>Choose <strong>Prepare this packet’s backs</strong> for the sheet you want. Keep blank paper loaded while the Mac finishes its current work and reserves the printer. When Printer says the selected packet is ready to reload, verify that its front is dry and match the printed job and packet label. Remove unused blank paper, then flip and reload the entire matching sheet using your verified orientation. Older multi-sheet packets must stay together in their tested order.</p>
    <p>Choose <strong>Confirm this paper is reloaded</strong>, check the acknowledgement and choose <strong>Confirm and print this packet’s backs</strong>. Afterward, remove the printed or flipped paper, restore blank paper, check the paper-clearance acknowledgement and choose <strong>Confirm blank paper is ready</strong>. Other front jobs resume only after that step. Cancel remaining backs if they are no longer needed; completed fronts stay recorded. Drying, lamination and cutting remain household tasks. Older in-progress jobs keep their original sequence until finished.</p>
    <h3>Printer controls and alerts</h3>
    <p><a href="#print-station">Printer</a> shows connection, health, the active batch and reload actions. The overview explains reported faults and unavailable status directly. Companion 2.53.3 or newer displays Epson's routine ink-tank reminder as information, separately from actual faults; it does not mean the ink is empty. Physical proof checks remain separate in Printer settings. Pausing stops new submissions; existing pages can keep printing. An uncertain submission requires reconciliation before another attempt, so it cannot silently print twice.</p>
    <p>With companion 2.57.2 or newer, an unreadable status stays <strong>unavailable</strong>; saved submission and completion receipts remain intact. Idle status-read failures stay in CLC. If the Mac cannot check an already-spooled pass twice in a row, Proxy Balboa may send a <strong>Print status unavailable</strong> alert with its job and pass details and mention the operator. Check that exact job before taking action. Confirmed paper, ink and stopped-queue alerts still apply.</p>
    <p><strong>Printer settings</strong> groups Print recipe, Discord printer alerts and Companion updates. Admins can connect, save, explicitly test or disconnect Discord. With companion 2.56.0 or newer, Proxy Balboa posts a channel message when a new batch joins CLC’s print queue, naming the requester, batch and card count. It does not mention anyone or mean that Epson has started. Jobs waiting behind another batch still get queue messages. Generating a PDF without queueing it does not send one.</p>
    <p>With companion 2.54.0 or newer, Proxy Balboa sends a message naming the whole job when all its print passes have completed in the Mac spooler. Completion and test messages never mention a user directly. The optional Discord user ID is used only for alerts that need help, such as flipping paper or correcting a printer error. Jobs already completed before the upgrade are not announced again. Spooler completion does not confirm the physical quality or usability of the cards.</p>
    <p>Fronts-finished messages announce saved backs without a personal mention. A flip alert mentions you only after a packet you selected has reserved the printer; a paper-clearance alert requests blank paper before other jobs resume. Alerts identify the deck or list, batch and packet. Companion 2.53 or newer also checks the local printer queue about once a minute and alerts on reported paper, jam, offline, stopped or failed-pass conditions. New faults alert once per error episode; a healthy check permits alerts if the fault returns. Unknown status does not reset the episode. Alerts depend on what CUPS and the Epson driver report, and never pause, resume or retry printing.</p>
    <p>Proxy Balboa’s native print messages lead with the real event, then give plain details: job name, printer, full batch ID, packet, sheet count, error and next action as applicable. Companion 2.57.3 adds short sourced Rocky film excerpts with the movie and speaker shown. The pool matches readiness, success or setbacks; unavailable-status alerts keep their clear monitoring explanation. Different batches can get different lines, while the same event keeps its line. Mentions and printing controls stay unchanged. Deck/price alerts and slash replies keep their existing wording. <strong>Send test message</strong> sends a real channel message without requesting printing. Update controls require a compatible managed companion and an idle station.</p>
    <p><strong>Discord printer commands</strong> is a separate administrator setup under Printer settings. Webhooks send alerts but cannot read replies. Create a Discord application, set its interaction endpoint to the address shown in CLC, save its application ID and public key with the allowed server, channel and operator IDs, then register the commands using its bot token. CLC discards that token after registration. Follow the displayed installation link to add the commands to your server.</p>
    <p>In the configured channel, the configured operator can use <code>/proxy status</code> or <code>/proxy continue batch:&lt;full batch ID&gt;</code> after fixing the problem. If the pass was canceled, include <code>sheet:2</code> after one complete sheet, or the correct first unprinted sheet. Continue explicitly confirms the printer problem is resolved and the paper is ready. Back-pass recovery requires the packet checks in CLC’s Printer page. Replies are private, never mention anyone and confirm a queued request; the Mac must still check and apply it.</p>
    <p>Physical proof flags reflect tests the operator has actually approved. <strong>Test printing enabled</strong> means the Mac owner explicitly allows unverified recipes for testing; it does not mark front or duplex proofs as passed. Browser controls cannot change native printer options or those proof flags.</p>
    <h3>Record usable copies separately</h3>
    <p>PDF generation and printer completion do not add usable proxies to inventory. After checking the physical cards, use <strong>Confirm usable copies</strong> in CLC or ManaSync’s pending prints. Confirm the quantity that actually succeeded, including partial batches. Shared receipts prevent the same confirmation being counted twice.</p>
    <p>Opening the confirmation panel or choosing <strong>Refresh records</strong> checks ManaSync for decisions made there. Open panels update local progress automatically; hidden or collapsed panels stop polling. Remote reads are shared briefly across panels and tabs.</p>
    <p>If sending a plan fails repeatedly, or ManaSync rejects its artwork or permissions, CLC holds it for review. Resolve the displayed problem, then choose <strong>Retry sending saved plan</strong>. For a full artwork allowance, free space or change the allowance in ManaSync first. Retrying preserves the same plan and artwork; it does not send another job to the printer.</p>
    <p><strong>Record a manual print</strong> prepares inventory records for printing done through another tool. It does not generate PDFs or send paper to the printer. Its <strong>Confirm printed quantity</strong> action records the usable physical result. See <a href="#guide/connections">Connect ManaSync</a> for collection access and reconciliation.</p>
  </div>;
}

function DahlePunch() {
  const { bleedMm, stripSize, stripWidthMm, topMarginMm } = DAHLE_A4_LAYOUT;
  return <div className="guide-section">
    <h2>Cut with the Dahle 550 and R3 punch</h2>
    <p>Under <strong>Paper and layout</strong>, choose the <strong>A4 3×3</strong> or <strong>US Letter 3×3</strong> Dahle preset. Both fit nine 63 × 88 mm cards with {bleedMm} mm bleed on every edge and {2 * bleedMm} mm between finished cards. Each sheet cuts into three row strips, {stripSize} on A4 or {DAHLE_LETTER_LAYOUT.stripSize} on Letter.</p>
    <p>For foil stock, choose <strong>Rainbow foil</strong> or <strong>Surge foil</strong> under <strong>Artwork color</strong> when reviewing or regenerating a Dahle batch. Compare it with <strong>Standard</strong> on the same foil stock using identical printer settings.</p>
    <p>If small white text fills in on dark card areas, select <strong>Thicken white text</strong> on that card in the review and choose <strong>Light</strong> or <strong>Medium</strong>. CLC marks cards whose white text is unusually thin and leaves the choice to you. A tracked deck remembers each choice for that exact printing, also when you print one of its comparisons. To treat the whole batch the same way, choose a boost under <strong>Small white text</strong>. Thickening also smooths larger white lettering on Scryfall images. Print one unchanged sheet and one thickened sheet with the same paper and printer settings and compare them first. Saved MPC artwork and complete meld results are not changed, and thickening cannot add detail missing from the scan.</p>
    <h3>Print at 100%</h3>
    <p>Download the PDFs and print on the selected paper size using <strong>Actual Size (100%)</strong> in bordered mode. Turn off Fit to Page and borderless enlargement. For double-faced cards, use a portrait long-edge flip and finish both sides before trimming.</p>
    <h3>Trim four times</h3>
    <p>Earlier Dahle PDFs may have 90 mm strips. Measure between the cut lines or row ticks on your PDF to set the stop.</p>
    <ol className="guide-steps">
      <li>Place the sheet face up, with the top of the printed cards toward the blade and a factory long edge against the Dahle’s perpendicular scale bar. Leave the stop clear. Align the first cut with the blade. It is {topMarginMm} mm from the top on new A4 PDFs and {DAHLE_LETTER_LAYOUT.topMarginMm} mm on Letter. On marked Letter sheets, cut along the edge of each outer lime guide closest to the edge of the paper. Cut through the center of the two middle guides.</li>
      <li>Rotate the sheet 180° in its plane. For new PDFs, set the factory stop to <strong>{stripWidthMm} mm from the blade</strong>. Put the fresh short edge against the stop, with a factory long edge square against the scale bar. Cut and keep the row between the stop and the blade.</li>
      <li>Move the remaining sheet back onto the bed without rotating it. Put its new cut edge against the same stop. Repeat twice, keeping the next two rows. Discard the final offcut.</li>
      <li>Turn each row strip 90° so the short end enters the punch first and the cards advance single file. Keep both end margins for handling. Center each card in the die window before pulling the lever.</li>
    </ol>
    <h3>Proof one sheet with your equipment</h3>
    <p>Before the first wider batch, check that all four strip boundaries printed and are spaced {stripWidthMm} mm apart. Trim one strip and dry-feed its full length through the punch, then try all three positions using your intended stock. Check the centering, corners and handling of the last card. Check both faces if you print duplex.</p>
    <p>Choose <strong>Include strip cut lines and R3 corner guides</strong> in the Dahle review or one-sheet proof. Measure the 50 mm scale line before trimming. On Letter the scale runs down the side. Line up the Dahle blade with the lime lines in the side margins. Feed a strip front side up with the lever raised. Look straight down and nudge in opposite directions until lime peeks into the opening. Center between those positions, with all four guides hidden and the strip square. On the first cut, check that all guide ink stayed on the scrap and the card is centered on both faces.</p>
  </div>;
}

function Connections() {
  return <div className="guide-section">
    <h2>Connect ManaSync</h2>
    <p><a href="#connections">Connections</a> has two independent directions. ManaSync manages collections, purchases and proxy inventory; CLC manages deck versions, artwork and print preparation.</p>
    <h3>Show your ManaSync collection in CLC</h3>
    <ol className="guide-steps">
      <li>Open ManaSync, then <strong>More → Integration access → Personal app tokens</strong>. Create a CLC token with collection-read and proxy-write permissions.</li>
      <li>In CLC Connections, paste it under <strong>ManaSync collection in CLC</strong> and choose <strong>Connect ManaSync</strong>. The default server is manasync.net; Other server is available for a different instance.</li>
      <li>Verify the displayed account. Use <strong>Check connection</strong> to check it again; <strong>Edit connection</strong> and <strong>Disconnect</strong> are beside it.</li>
    </ol>
    <p>One original in any printing permits any number of proxy copies. Incoming originals count too; owning only a proxy does not count as owning an original. Missing ownership is Unknown when a connection or lookup fails, so it is not automatically added to shopping.</p>
    <p>Confirmed proxy batches have fixed account and receipt identities. Changing connections does not move old batches to a new owner. If an inventory confirmation is uncertain, retry that operation; deliberate corrections use the shared confirmation history rather than a second print record.</p>
    <h3>Optionally show CLC decks in ManaSync</h3>
    <p>Open <strong>CLC decks in ManaSync</strong> in Connections. Active deck tokens appear first; revoke access there or create another token. Read access is included. <strong>Allow proposed edits</strong> lets ManaSync send changes for review in CLC. <strong>Allow new decks</strong> permits immediate creation of a new deck; it does not require a proposal review.</p>
    <p>Copy a new token when shown and enter it in ManaSync’s CLC connection. The secret is shown only once. Enabling collection access in the first direction does not grant either optional deck permission in the other direction.</p>
    <p>Printer Discord alerts are configured separately in <a href="#print-station">Printer → Printer settings</a>.</p>
  </div>;
}

function Account() {
  return <div className="guide-section">
    <h2>Account and administration</h2>
    <p><a href="#settings">Account</a> keeps your profile and email together. Save an email before verifying it; resend verification if needed. Open <strong>Security</strong> to change your password. If you cannot log in, request a reset from the login dialog.</p>
    <p><strong>My invitations</strong> appears for admins and users with invitation permission. Create a code with a use limit, copy it or remove it. Account deletion is a separate disclosure and requires typing your username; it permanently removes associated CLC data.</p>
    <h3>Administration</h3>
    <p>Only admins can open Administration or use its actions. Moving a control between sections does not grant access to other users.</p>
    <ul>
      <li><strong>Overview</strong>: current app counts, runtime status and recent activity.</li>
      <li><strong>Users</strong>: search, sort and export users. Open Manage for a user’s password/session controls, role and invitation access, suspension, unlock or deletion.</li>
      <li><strong>All invitations</strong>: review and remove codes across the instance. Create personal codes in Account → My invitations.</li>
      <li><strong>App settings</strong>: registration, price display, deck monitoring and version limits. Closed registration prevents new account registration.</li>
      <li><strong>Shared links</strong>: review and delete public comparison links.</li>
      <li><strong>Audit log</strong>: browse/filter activity and manage audit retention.</li>
      <li><strong>System</strong>: download a database backup, clean up expired verification/reset tokens and review emergency lockdown.</li>
    </ul>
    <p>Lockdown suspends non-admin accounts and invalidates their sessions. Restore each account from Users. Destructive actions retain their confirmation steps; deleting a user requires their username.</p>
  </div>;
}

function Reference() {
  return <div className="guide-section">
    <h2>Formats and tools</h2>
    <h3>Deck text</h3>
    <p>CLC accepts plain quantities, Arena/MTGO-style exports, supported CSV imports, set codes, collector numbers and foil markers. Use an explicit Sideboard header or SB: prefix; blank lines alone do not reliably identify a sideboard.</p>
    <pre>{'1 Sol Ring (CMM) [396]\n1 Delver of Secrets // Insectile Aberration (ISD) [51]\n1 Lightning Bolt (M10) [146] *F*\n\nSideboard\n1 Negate'}</pre>
    <p>Full double-faced names are supported. Supplying set and collector details keeps the intended printing distinct. Check metadata coverage feedback after imports. Name-only providers may need printing details carried forward from your saved version; review the result if multiple printings are possible.</p>
    <h3>URL imports</h3>
    <p>Archidekt and Moxfield provide printing metadata when available. DeckCheck, TappedOut and Deckstats commonly supply names and quantities. MTGGoldfish and TCGPlayer handlers are also available, but provider restrictions or login requirements may block an import. Use a text/file export when a site cannot be reached. Private provider pages require a supported accessible export.</p>
    <h3>Exports</h3>
    <ul>
      <li><strong>Copy changes</strong>: a readable changelog. Export also includes Reddit formatting, structured JSON and Archidekt text.</li>
      <li><strong>Deck text</strong>: the full saved list with printing metadata.</li>
      <li><strong>Copy for MPCFill</strong>: additions in MPC paste format.</li>
      <li><strong>TTS</strong>: a Tabletop Simulator deck file with resolved card images.</li>
      <li><strong>Image ZIPs</strong>: unique image files; repeated card quantities do not duplicate image files. Required DFC faces are included. Incomplete or legacy unverified image jobs need regeneration.</li>
    </ul>
    <h3>MPCFill artwork</h3>
    <p>Open MPCFill artwork from a deck’s Export menu. Browse card art with DPI, language, ordered sources, tags and fuzzy-search settings. Saved overrides preserve selected artwork; Reset Art clears those choices.</p>
    <p>If another tab or device updates the saved art first, your draft stays available for review. Use the saved choices or explicitly replace them with yours after checking the differences. If browser storage fails, keep the tab open until you resolve the draft. A failed save does not silently overwrite newer art; already-generated PDFs keep their original choices.</p>
    <p><strong>Download MPCFill XML</strong> prepares the desktop MPC Autofill workflow with the selected cardstock. Download ZIP gathers selected images. <strong>Save art for home PDFs</strong> makes a selection available to CLC print review. Neither XML nor an image ZIP automatically submits a home print job.</p>
    <h3>When a result looks wrong</h3>
    <ul>
      <li>Check whether both lists include quantities, sideboard markers and the intended printing details.</li>
      <li>Compare again after editing an input; a displayed comparison stays tied to its earlier text.</li>
      <li>Refresh the print review after changing artwork or selection. View filters never remove cards from the PDF.</li>
      <li>Retry an uncertain saved request using its recovery action. A new request can create another batch or record.</li>
      <li>Reconnect for private data, images and source imports. An offline shell does not cache collection or deck API responses.</li>
    </ul>
  </div>;
}

export default function GuidePage() {
  const [active, setActive] = useState(topicFromHash);
  useEffect(() => {
    const update = () => setActive(topicFromHash());
    window.addEventListener('hashchange', update);
    return () => window.removeEventListener('hashchange', update);
  }, []);
  const Content = SECTIONS.find(section => section.key === active).component;
  return <div className="guide-page">
    <header className="page-heading"><h1>Guide</h1><p>Find the next step for the task you are working on.</p></header>
    <aside className="guide-sidebar">
      <nav className="guide-sidebar-nav" aria-label="Guide topics">
        {SECTIONS.map(section => <a key={section.key} href={`#guide/${section.key}`} className={`guide-nav-item${active === section.key ? ' guide-nav-item--active' : ''}`} aria-current={active === section.key ? 'page' : undefined}>{section.label}</a>)}
      </nav>
      <label className="guide-section-select">Guide topic<select value={active} onChange={event => { window.location.hash = `guide/${event.target.value}`; }}>{SECTIONS.map(section => <option key={section.key} value={section.key}>{section.label}</option>)}</select></label>
    </aside>
    <article className="guide-content" aria-live="polite"><Content /></article>
  </div>;
}
