import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mkdtempSync, rmSync, writeFileSync, truncateSync, utimesSync, existsSync, statSync, symlinkSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MAX_IMAGE_BYTES } from './imageValidation.js';

const reads = vi.hoisted(() => ({ readFileSync: vi.fn() }));
vi.mock('fs', async importOriginal => {
  const actual = await importOriginal();
  reads.readFileSync.mockImplementation(actual.readFileSync);
  return { ...actual, readFileSync: reads.readFileSync };
});
let dir, cache;
beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), 'clc-cache-size-'));
  vi.stubEnv('IMAGE_CACHE_DIR', dir);
  vi.resetModules();
  cache = await import('./imageCache.js');
  reads.readFileSync.mockClear();
});
afterEach(() => { vi.unstubAllEnvs(); rmSync(dir, { recursive: true, force: true }); });

describe('exact printing cache keys', () => {
  it('keeps existing keys and stores marked collectors and their faces separately', () => {
    expect(cache.buildCacheKey('M10', 'DDO-20', 'back')).toBe('m10_DDO-20_back.png');
    const collectors = ['17', '17★', '17†', '17‡'];
    writeFileSync(join(dir, 'm10_17.png'), 'legacy unmarked printing');
    for (const collector of collectors.slice(1)) {
      expect(cache.getCachedImage('m10', collector)).toBeNull();
      cache.cacheImage('m10', collector, null, Buffer.from(`${collector} front`));
      cache.cacheImage('m10', collector, 'back', Buffer.from(`${collector} back`));
    }
    expect(cache.getCachedImage('m10', '17')).toEqual(Buffer.from('legacy unmarked printing'));
    for (const collector of collectors.slice(1)) {
      expect(cache.getCachedImage('m10', collector)).toEqual(Buffer.from(`${collector} front`));
      expect(cache.getCachedImage('m10', collector, 'back')).toEqual(Buffer.from(`${collector} back`));
    }
  });
});

describe('bounded disk cache reads', () => {
  it('leaves unrelated PNGs and symlinks in the cache directory untouched', () => {
    const path = join(dir, 'artwork.png'), link = join(dir, 'm10_147.png');
    writeFileSync(path, 'ordinary');
    utimesSync(path, 0, 0);
    symlinkSync(path, link);
    expect(cache.cleanExpiredImages().deletedCount).toBe(0);
    expect(cache.enforceSizeLimit(1 / 1024 / 1024).evictedCount).toBe(0);
    expect(existsSync(path) && existsSync(link)).toBe(true);
  });
  it('evicts by last use without renewing the 24-hour cache deadline', () => {
    const hours = 3600 * 1000;
    const older = join(dir, cache.cacheImage('m10', '146', null, Buffer.from('a')));
    const newer = join(dir, cache.cacheImageByName('Sol Ring', null, Buffer.from('b')));
    const expired = join(dir, cache.cacheReviewedImage('printed', Buffer.from('c')));
    const timestamp = new Date(Date.now() - 23 * hours);
    utimesSync(older, timestamp, timestamp);
    const modified = statSync(older).mtimeMs;
    utimesSync(newer, new Date(Date.now() - hours), new Date(Date.now() - hours));
    utimesSync(expired, new Date(), new Date(Date.now() - 24 * hours));
    expect(cache.getCachedImage('m10', '146')).toEqual(Buffer.from('a'));
    expect(statSync(older).mtimeMs).toBeCloseTo(modified, 2);
    expect(cache.getCachedReviewedImage('printed')).toBeNull();
    expect(cache.cleanExpiredImages()).toEqual({ deletedCount: 1, freedBytes: 1 });
    expect(existsSync(expired)).toBe(false);
    expect(cache.enforceSizeLimit(1 / 1024 / 1024)).toEqual({ evictedCount: 1, freedBytes: 1 });
    expect(existsSync(newer)).toBe(false);
    expect(existsSync(older)).toBe(true);
  });
  it('rejects oversized exact-printing and name-cache files before reading them into memory', () => {
    for (const filename of [cache.buildCacheKey('m10', '146'), cache.buildNameCacheKey('Lightning Bolt')]) {
      const path = join(dir, filename);
      writeFileSync(path, '');
      truncateSync(path, MAX_IMAGE_BYTES + 1); // sparse fixture, no large allocation
    }
    expect(cache.getCachedImage('m10', '146')).toBeNull();
    expect(cache.getCachedImageByName('Lightning Bolt')).toBeNull();
    expect(reads.readFileSync).not.toHaveBeenCalled();
  });
  it('honors the remaining job budget before reading a smaller cached image', () => {
    writeFileSync(join(dir, cache.buildCacheKey('m10', '146')), 'bytes');
    expect(cache.getCachedImage('m10', '146', null, 4)).toBeNull();
    expect(reads.readFileSync).not.toHaveBeenCalled();
    expect(cache.getCachedImage('m10', '146', null, 5)).toEqual(Buffer.from('bytes'));
    const reviewed = 'reviewed face fixture';
    cache.cacheReviewedImage(reviewed, Buffer.from('exact'));
    expect(cache.getCachedReviewedImage(reviewed, 4)).toBeNull();
    expect(reads.readFileSync).toHaveBeenCalledOnce();
    expect(cache.getCachedReviewedImage(reviewed, 5)).toEqual(Buffer.from('exact'));
  });
});
