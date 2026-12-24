const shortDateTime = { dateStyle: 'short', timeStyle: 'short' };

// Synced versions all share one automatic name, so the save date is what tells them apart.
export function versionLabel(version) {
  const createdAt = version?.created_at;
  const saved = createdAt && new Date(createdAt + (createdAt.endsWith('Z') ? '' : 'Z')).toLocaleString(undefined, shortDateTime);
  return [version?.nickname, saved].filter(Boolean).join(' · ');
}
