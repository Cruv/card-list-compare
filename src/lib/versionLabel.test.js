import { describe, expect, it } from 'vitest';
import { versionLabel } from './versionLabel';

const short = (...utc) => new Date(Date.UTC(...utc)).toLocaleString(undefined, { dateStyle: 'short', timeStyle: 'short' });

describe('versionLabel', () => {
  it('tells apart versions that share an automatic name, even on the same day', () => {
    const labels = ['2026-12-20 03:14:05', '2026-12-20 03:40:00', '2026-12-21 03:14:05']
      .map(created_at => versionLabel({ nickname: 'archidekt source', created_at }));
    expect(new Set(labels).size).toBe(3);
    expect(labels[0]).toBe(`archidekt source · ${short(2026, 11, 20, 3, 14, 5)}`);
  });

  it('shows only the date when a version has no name', () => {
    expect(versionLabel({ nickname: null, created_at: '2026-12-20 03:14:05' })).toBe(short(2026, 11, 20, 3, 14, 5));
  });

  it('reads stored times as UTC with or without a Z', () => {
    expect(versionLabel({ created_at: '2026-12-20T03:14:05Z' })).toBe(versionLabel({ created_at: '2026-12-20T03:14:05' }));
  });

  it('leaves out a missing date', () => {
    expect(versionLabel({ nickname: 'Before the event', created_at: null })).toBe('Before the event');
  });
});
