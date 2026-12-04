import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';

export function fixtureStackDownloads(outputDir, frontSheets, backSheets) {
  return [['stack-fronts', frontSheets], ['stack-backs', backSheets]].map(([id, pageCount]) => {
    const path = join(outputDir, `${id}.pdf`);
    const bytes = Buffer.from(`%PDF-1.4\nSynthetic ${id}, ${pageCount} pages\n%%EOF\n`);
    writeFileSync(path, bytes);
    return { id, kind: id, path, pageCount, sheetCount: pageCount, size: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex') };
  });
}
