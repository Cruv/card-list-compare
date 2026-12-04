import { useCallback, useEffect } from 'react';
import useRemoteRead from '../../hooks/useRemoteRead';
import AdminReadError from './AdminReadError';
import { getAdminStats, getAdminAuditLog } from '../../lib/api';

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}

function formatUptime(seconds) {
  if (!seconds && seconds !== 0) return '...';
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (d > 0) return `${d}d ${h}h ${m}m`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

function timeAgo(iso) {
  if (!iso) return '';
  const date = new Date(iso + (iso.endsWith('Z') ? '' : 'Z'));
  const seconds = Math.floor((Date.now() - date.getTime()) / 1000);
  if (seconds < 60) return 'just now';
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `${minutes}m ago`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days < 30) return `${days}d ago`;
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

const readRecentAudit = signal => getAdminAuditLog({ limit: 5 }, signal);

export default function AdminDashboard() {
  const { data: stats, loading: statsLoading, error: statsError, refresh: refreshStats } = useRemoteRead(getAdminStats);
  const { data: audit, loading: auditLoading, error: auditError, refresh: refreshAudit } = useRemoteRead(readRecentAudit);
  const recentAudit = audit?.entries ?? [];
  const loading = statsLoading || auditLoading;
  const loadData = useCallback(() => {
    refreshStats();
    refreshAudit();
  }, [refreshStats, refreshAudit]);

  useEffect(() => {
    if (loading) return;
    const timer = setTimeout(loadData, 60000);
    return () => clearTimeout(timer);
  }, [loadData, loading]);

  return (
    <div>
      <div className="admin-dashboard-header">
        <h3>Overview</h3>
        <button
          className="btn btn-secondary btn-sm admin-refresh-btn"
          onClick={loadData}
          type="button"
          disabled={loading}
        >
          {loading ? 'Refreshing...' : 'Refresh'}
        </button>
      </div>

      {statsError && <AdminReadError label="dashboard statistics" error={statsError} retry={refreshStats} />}
      {stats && (
        <div className="admin-stats-grid">
          <div className="admin-stat-card">
            <div className="admin-stat-value">{stats.totalUsers}</div>
            <div className="admin-stat-label">Users</div>
          </div>
          <div className="admin-stat-card">
            <div className="admin-stat-value">{stats.recentLogins}</div>
            <div className="admin-stat-label">Active (7d)</div>
          </div>
          <div className="admin-stat-card">
            <div className="admin-stat-value">{stats.suspendedUsers}</div>
            <div className="admin-stat-label">Suspended</div>
          </div>
          <div className="admin-stat-card">
            <div className="admin-stat-value">{stats.totalTrackedDecks}</div>
            <div className="admin-stat-label">Tracked Decks</div>
          </div>
          <div className="admin-stat-card">
            <div className="admin-stat-value">{stats.totalSnapshots}</div>
            <div className="admin-stat-label">Snapshots</div>
          </div>
          <div className="admin-stat-card">
            <div className="admin-stat-value">{stats.totalSharedComparisons}</div>
            <div className="admin-stat-label">Shared Links</div>
          </div>
          <div className="admin-stat-card">
            <div className="admin-stat-value">{formatBytes(stats.dbSizeBytes)}</div>
            <div className="admin-stat-label">Database Size</div>
          </div>
          <div className="admin-stat-card">
            <div className="admin-stat-value">{formatUptime(stats.uptime)}</div>
            <div className="admin-stat-label">Uptime</div>
          </div>
          <div className="admin-stat-card">
            <div className="admin-stat-value">{formatBytes(stats.memoryUsage?.heapUsed || 0)}</div>
            <div className="admin-stat-label">Memory</div>
          </div>
          <div className="admin-stat-card">
            <div className="admin-stat-value">{stats.nodeVersion || '...'}</div>
            <div className="admin-stat-label">Node</div>
          </div>
        </div>
      )}

      {auditError && <AdminReadError label="recent activity" error={auditError} retry={refreshAudit} />}
      {recentAudit.length > 0 && (
        <div>
          <h4 className="admin-subsection-title">
            Recent Activity
          </h4>
          <ul className="admin-audit-list">
            {recentAudit.map(entry => (
              <li key={entry.id} className="admin-audit-row">
                <span className="admin-audit-time">{timeAgo(entry.created_at)}</span>
                <span className="admin-audit-body">
                  <span className="admin-audit-summary">
                    <strong>{entry.admin_username}</strong>{' '}
                    {entry.action.replace(/_/g, ' ')}
                    {entry.target_username ? <> &rarr; <strong>{entry.target_username}</strong></> : null}
                  </span>
                  {entry.details && (
                    <div className="admin-audit-detail">{entry.details}</div>
                  )}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}

    </div>
  );
}
