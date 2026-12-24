const minute = version => String(version?.created_at).slice(0, 16);

// Synced versions all share one automatic name, so the save date is what tells them apart.
// Seconds appear only when another version in the list has the same name and minute.
export function versionLabel(version, versions = []) {
  const createdAt = version?.created_at;
  const timeStyle = versions.some(other => other.id !== version?.id && other.nickname === version?.nickname
    && minute(other) === minute(version)) ? 'medium' : 'short';
  const saved = createdAt && new Date(createdAt + (createdAt.endsWith('Z') ? '' : 'Z')).toLocaleString(undefined, { dateStyle: 'short', timeStyle });
  return [version?.nickname, saved].filter(Boolean).join(' · ');
}
