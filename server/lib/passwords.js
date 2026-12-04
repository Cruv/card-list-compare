import { createHash } from 'node:crypto';
import bcrypt from 'bcryptjs';

// bcrypt accepts 72 bytes. Keep legacy hashes readable and bind the full
// password for new credentials at or above this limit, including UTF-8 text.
const longPasswordPrefix = 'bcrypt-sha256:';
const digest = password => createHash('sha256').update(password, 'utf8').digest('base64');

export async function hashPassword(password) {
  if (Buffer.byteLength(password, 'utf8') < 72) return bcrypt.hash(password, 10);
  return longPasswordPrefix + await bcrypt.hash(digest(password), 10);
}

export function verifyPassword(password, hash) {
  return hash.startsWith(longPasswordPrefix)
    ? bcrypt.compare(digest(password), hash.slice(longPasswordPrefix.length))
    : bcrypt.compare(password, hash);
}
