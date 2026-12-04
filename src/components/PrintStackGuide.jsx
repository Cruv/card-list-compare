/** The colored short edge is the same physical edge before and after the turn. */
export default function PrintStackGuide({ backSheets, batchId, portrait }) {
  return <ol className="print-stack-steps" aria-label="How to reload numbered sheets">
    <li>
      <svg viewBox="0 0 200 108" aria-hidden="true" focusable="false">
        <path className="stack-sheet-marked" d="m24 85 88-13 53 9-87 16z" />
        <path className="stack-sheet" d="m33 72 81-12 53 10-81 14z" />
        <path className="stack-sheet" d="m33 63 81-12 53 10-81 14z" />
        <path className="stack-printer" d="M27 13h146v32l-9 10H38l-11-9z" />
        <path className="stack-slot" d="M50 37h99v8H50z" />
        <path className="stack-sheet" d="M58 41h80l8 17-73 9z" />
        <path className="stack-line" d="m77 47 39-1m-33 7 38-2" />
        <path className="stack-callout-line" d="m68 93-11 10H5" />
        <text className="stack-callout-text" x="4" y="99">First out</text>
      </svg>
      <strong>Print the fronts PDF</strong>
      <p>Sheets marked <b>SAVE FOR BACK</b> print first. Back 1/{backSheets} lands at the bottom. Keep the numbered sheets together{batchId && <> for batch <b>{batchId}</b></>}.</p>
    </li>
    <li>
      <svg viewBox="0 0 200 108" aria-hidden="true" focusable="false">
        <path className="stack-arrow" d="M63 28C70 5 126 5 136 28m-12-5 12 5 2-12" />
        <path className="stack-sheet" d="M32 34h47v59H32z" />
        <path className="stack-cards" d="M38 41h14v17H38z M59 41h14v17H59z M38 64h14v17H38z M59 64h14v17H59z" />
        <path className="stack-sheet" d="M124 34h47v59h-47z" />
        <text className="stack-paper-text" x="147" y="60">BLANK</text>
        <text className="stack-paper-text" x="147" y="73">SIDE</text>
        <path className="stack-edge" d="M33 91h45m47 0h45" />
      </svg>
      <strong>Turn the dry stack over</strong>
      <p>{portrait ? 'Flip the numbered sheets together along the long edge, like turning a book.' : 'Turn the numbered sheets together using the refeed orientation for this layout.'} The blank sides face up.</p>
    </li>
    <li>
      <svg viewBox="0 0 200 108" aria-hidden="true" focusable="false">
        <path className="stack-printer" d="M26 76h149l9 15v10H18V90z" />
        <path className="stack-slot" d="M40 83h119v6H40z" />
        <path className="stack-sheet" d="M67 15h67l-3 70H71z" />
        <path className="stack-edge" d="M72 83h58" />
        <path className="stack-arrow" d="M100 42v26m-9-10 9 10 9-10" />
        <text className="stack-paper-text" x="100" y="33">BLANK SIDE</text>
        <path className="stack-callout-line" d="m128 81 12-18h50" />
        <text className="stack-callout-text" x="196" y="57" textAnchor="end">Back 1/{backSheets}</text>
      </svg>
      <strong>Load and print the backs PDF</strong>
      <p>Feed the same short edge first. {backSheets === 1
        ? <>Load the sheet marked <b>Back 1/1</b>.</>
        : <>Load the stack so the Epson picks up <b>Back 1/{backSheets}</b> first and <b>Back {backSheets}/{backSheets}</b> last.</>}</p>
    </li>
  </ol>;
}
