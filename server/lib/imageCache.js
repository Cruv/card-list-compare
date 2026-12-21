/**
 * Persistent disk cache for Scryfall card images.
 * Reviewed faces use their frozen provider identity and URL. Legacy downloads use printing or name keys.
 * LRU eviction enforced by configurable size cap (admin setting: max_image_cache_mb).
 */

import { createHash } from 'node:crypto';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import { mkdirSync, existsSync, readFileSync, writeFileSync, readdirSync, statSync, lstatSync, unlinkSync, utimesSync } from 'fs';

import { MAX_IMAGE_BYTES } from './imageValidation.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const DB_PATH = process.env.DB_PATH || join(__dirname, '..', 'data', 'cardlistcompare.db');
const DATA_DIR = dirname(DB_PATH);
const CACHE_DIR = process.env.IMAGE_CACHE_DIR || join(DATA_DIR, 'image-cache');
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;

/** Initialize the cache directory. Call at server startup. */
export function initImageCache() {
  mkdirSync(CACHE_DIR, { recursive: true });
  return CACHE_DIR;
}

/** Get the cache directory path. */
export function getCacheDir() {
  return CACHE_DIR;
}

/**
 * Build a filesystem-safe cache key for a card image.
 * @param {string} set — set code (e.g. 'm10')
 * @param {string} collector — collector number (e.g. '227', '136p')
 * @param {string} [face] — 'back' for DFC back face, omit for front
 * @returns {string} filename like 'm10_227.png' or 'ltr_551_back.png'
 */
export function buildCacheKey(set, collector, face) {
  if (set && collector) {
    const s = set.toLowerCase().replace(/[^a-z0-9]/g, '');
    // Keep existing ASCII keys. Escape other characters so a marked collector
    // number cannot read or overwrite an unmarked printing's cache entry.
    const c = String(collector).replace(/[^a-zA-Z0-9_-]/gu, char => `~${char.codePointAt(0).toString(16)}~`);
    const suffix = face ? `_${face}` : '';
    return `${s}_${c}${suffix}.png`;
  }
  // Fallback: no set/collector — should not happen often since Scryfall resolves it
  return null;
}

/**
 * Build a name-based cache key for cards without set/collector metadata.
 * @param {string} name — card display name
 * @param {string} [face] — 'back' for DFC back face
 * @returns {string} filename like '_name_lightning_bolt.png'
 */
export function buildNameCacheKey(name, face) {
  const safe = name.toLowerCase().replace(/[^a-z0-9]/g, '_').replace(/_+/g, '_').replace(/^_|_$/g, '');
  const suffix = face ? `_${face}` : '';
  return `_name_${safe}${suffix}.png`;
}

function readImage(key, maxBytes) {
  if (!key) return null;
  const filePath = join(CACHE_DIR, key);
  if (!existsSync(filePath)) return null;
  try {
    const stat = lstatSync(filePath);
    if (!stat.isFile() || stat.size > Math.min(maxBytes, MAX_IMAGE_BYTES)
      || Date.now() - stat.mtimeMs >= CACHE_TTL_MS) return null;
    // Reads affect LRU order only. Never extend the download's 24-hour lifetime.
    utimesSync(filePath, new Date(), stat.mtimeMs / 1000);
    return readFileSync(filePath);
  } catch {
    return null;
  }
}

function writeImage(key, buffer) {
  if (!key) return null;
  try {
    writeFileSync(join(CACHE_DIR, key), buffer);
    return key;
  } catch (err) {
    console.error('Image cache write error:', err.message);
    return null;
  }
}

export function getCachedImage(set, collector, face, maxBytes = MAX_IMAGE_BYTES) {
  return readImage(buildCacheKey(set, collector, face), maxBytes);
}
export function cacheImage(set, collector, face, buffer) {
  return writeImage(buildCacheKey(set, collector, face), buffer);
}

export function getCachedImageByName(name, face, maxBytes = MAX_IMAGE_BYTES) {
  return readImage(buildNameCacheKey(name, face), maxBytes);
}
export function cacheImageByName(name, face, buffer) {
  return writeImage(buildNameCacheKey(name, face), buffer);
}

// This namespace cannot collide with a legacy set/collector or name key.
// Keep the .png suffix so existing disk budget, age and LRU policies apply.
function reviewedImageKey(sourceIdentity) {
  return `reviewed-v1-${createHash('sha256').update(sourceIdentity).digest('hex')}.png`;
}
export function getCachedReviewedImage(sourceIdentity, maxBytes = MAX_IMAGE_BYTES) {
  return readImage(reviewedImageKey(sourceIdentity), maxBytes);
}
export function cacheReviewedImage(sourceIdentity, buffer) {
  return writeImage(reviewedImageKey(sourceIdentity), buffer);
}

// Automatic eviction is restricted to CLC cache entries. Do not follow
// symlinks or sweep arbitrary PNGs when a custom cache path is configured.
function cachedFiles() {
  if (!lstatSync(CACHE_DIR).isDirectory()) return [];
  const key = /^(?:reviewed-v1-[a-f0-9]{64}|_name_[a-z0-9_]+|[a-z0-9]+_[a-zA-Z0-9_~-]+)\.png$/;
  return readdirSync(CACHE_DIR, { withFileTypes: true })
    .filter(entry => entry.isFile() && key.test(entry.name)).map(entry => entry.name);
}

/**
 * Enforce the size cap by evicting least-recently-used files.
 * @param {number} maxMb — max cache size in MB (0 = unlimited)
 * @returns {{ evictedCount: number, freedBytes: number }}
 */
export function enforceSizeLimit(maxMb) {
  if (!maxMb || maxMb <= 0) return { evictedCount: 0, freedBytes: 0 };

  const maxBytes = maxMb * 1024 * 1024;
  let files;
  try {
    files = cachedFiles()
      .map(f => {
        const p = join(CACHE_DIR, f);
        const stat = statSync(p);
        return { path: p, size: stat.size, lastUse: Math.max(stat.atimeMs, stat.mtimeMs) };
      });
  } catch {
    return { evictedCount: 0, freedBytes: 0 };
  }

  const totalSize = files.reduce((sum, f) => sum + f.size, 0);
  if (totalSize <= maxBytes) return { evictedCount: 0, freedBytes: 0 };

  files.sort((a, b) => a.lastUse - b.lastUse);

  let evictedCount = 0;
  let freedBytes = 0;
  let currentSize = totalSize;

  for (const file of files) {
    if (currentSize <= maxBytes) break;
    try {
      unlinkSync(file.path);
      currentSize -= file.size;
      freedBytes += file.size;
      evictedCount++;
    } catch { /* ignore individual file errors */ }
  }

  return { evictedCount, freedBytes };
}

/**
 * Delete cached images 24 hours after download, regardless of access time.
 * @returns {{ deletedCount: number, freedBytes: number }}
 */
export function cleanExpiredImages() {
  const now = Date.now();
  let deletedCount = 0;
  let freedBytes = 0;

  try {
    const files = cachedFiles();
    for (const f of files) {
      const p = join(CACHE_DIR, f);
      try {
        const stat = lstatSync(p);
        if (stat.isFile() && now - stat.mtimeMs >= CACHE_TTL_MS) {
          unlinkSync(p);
          deletedCount++;
          freedBytes += stat.size;
        }
      } catch { /* ignore individual file errors */ }
    }
  } catch { /* ignore if dir doesn't exist */ }

  return { deletedCount, freedBytes };
}

/**
 * Get cache statistics.
 * @returns {{ totalFiles: number, totalSizeBytes: number }}
 */
export function getCacheStats() {
  let totalFiles = 0;
  let totalSizeBytes = 0;

  try {
    const files = readdirSync(CACHE_DIR).filter(f => f.endsWith('.png'));
    for (const f of files) {
      try {
        const stat = statSync(join(CACHE_DIR, f));
        totalFiles++;
        totalSizeBytes += stat.size;
      } catch { /* skip */ }
    }
  } catch { /* dir doesn't exist */ }

  return { totalFiles, totalSizeBytes };
}
