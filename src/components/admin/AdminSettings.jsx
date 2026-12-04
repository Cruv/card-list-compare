import { useState } from 'react';
import useRemoteRead from '../../hooks/useRemoteRead';
import AdminReadError from './AdminReadError';
import { getAdminSettings, updateAdminSetting } from '../../lib/api';
import { toast } from '../Toast';

export default function AdminSettings() {
  const { data, loading, error, refresh } = useRemoteRead(getAdminSettings);
  if (error) return <AdminReadError label="settings" error={error} retry={refresh} />;
  if (loading) return <p className="admin-empty">Loading...</p>;
  return <SettingsForm initialSettings={data.settings} />;
}

function SettingsForm({ initialSettings }) {
  const [settings, setSettings] = useState(initialSettings);

  async function handleRegistrationModeChange(value) {
    try {
      await updateAdminSetting('registration_enabled', value);
      setSettings(prev => ({ ...prev, registration_enabled: value }));
      const labels = { open: 'Open', invite: 'Invite Only', closed: 'Closed' };
      toast.success(`Registration mode set to ${labels[value] || value}`);
    } catch (err) {
      toast.error(err.message);
    }
  }

  async function handleToggleSetting(key, value) {
    try {
      await updateAdminSetting(key, value);
      setSettings(prev => ({ ...prev, [key]: value }));
      toast.success('Setting saved');
    } catch (err) {
      toast.error(err.message);
    }
  }

  async function handleNumericSetting(key, value) {
    const num = parseInt(value, 10);
    if (isNaN(num) || num < 0 || num > 1000) {
      toast.error('Value must be 0-1000 (0 = unlimited)');
      return;
    }
    try {
      await updateAdminSetting(key, String(num));
      setSettings(prev => ({ ...prev, [key]: String(num) }));
      toast.success('Setting saved');
    } catch (err) {
      toast.error(err.message);
    }
  }

  // Normalize legacy values
  const regMode = settings.registration_enabled === 'true' ? 'open'
    : settings.registration_enabled === 'false' ? 'closed'
    : settings.registration_enabled || 'open';

  const modeDescriptions = {
    open: 'Anyone can create an account freely.',
    invite: 'Users need a valid invite code to register. Admins and users with invite permission can generate codes.',
    closed: 'New account registration is disabled.',
  };

  return (
    <div>
      <h3>App settings</h3>
      <p className="admin-section-description">Changes save immediately. Numeric values save when you leave the field or press Enter.</p>

      <h4 className="admin-subsection-title">Registration</h4>
      <div className="admin-setting-row">
        <div>
          <div className="admin-setting-label">Registration Mode</div>
          <div className="admin-setting-desc">{modeDescriptions[regMode] || ''}</div>
        </div>
        <select aria-label="Registration Mode"
          className="admin-sort-select"
          value={regMode}
          onChange={e => handleRegistrationModeChange(e.target.value)}
        >
          <option value="open">Open</option>
          <option value="invite">Invite Only</option>
          <option value="closed">Closed</option>
        </select>
      </div>

      <h4 className="admin-subsection-title">Display</h4>
      <div className="admin-setting-row">
        <div>
          <div className="admin-setting-label">Price Display</div>
          <div className="admin-setting-desc">
            Show Scryfall card prices on card lines, deck summaries, and changelogs.
          </div>
        </div>
        <select aria-label="Price Display"
          className="admin-sort-select"
          value={settings.price_display_enabled || 'true'}
          onChange={e => handleToggleSetting('price_display_enabled', e.target.value)}
        >
          <option value="true">Enabled</option>
          <option value="false">Disabled</option>
        </select>
      </div>

      <h4 className="admin-subsection-title">Deck monitoring</h4>
      <div className="admin-setting-row">
        <div>
          <div className="admin-setting-label">Deck Change Notifications</div>
          <div className="admin-setting-desc">
            Automatically check tracked decks for changes and email users who opted in.
          </div>
        </div>
        <select aria-label="Deck Change Notifications"
          className="admin-sort-select"
          value={settings.notifications_enabled || 'true'}
          onChange={e => handleToggleSetting('notifications_enabled', e.target.value)}
        >
          <option value="true">Enabled</option>
          <option value="false">Disabled</option>
        </select>
      </div>

      <div className="admin-setting-row">
        <div>
          <div className="admin-setting-label">Notification Check Interval (hours)</div>
          <div className="admin-setting-desc">
            How often to check tracked decks for changes. Minimum 1 hour, maximum 168 (1 week).
          </div>
        </div>
        <input aria-label="Notification Check Interval (hours)"
          type="number"
          className="admin-setting-number"
          min="1"
          max="168"
          value={settings.notification_check_interval_hours || '6'}
          onChange={e => setSettings(prev => ({ ...prev, notification_check_interval_hours: e.target.value }))}
          onBlur={e => handleNumericSetting('notification_check_interval_hours', e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') handleNumericSetting('notification_check_interval_hours', e.target.value); }}
        />
      </div>

      <h4 className="admin-subsection-title">Version limits</h4>
      <div className="admin-setting-row">
        <div>
          <div className="admin-setting-label">Max Snapshots Per Deck</div>
          <div className="admin-setting-desc">
            Oldest unlocked snapshots are auto-pruned when this limit is exceeded. Set to 0 for unlimited.
          </div>
        </div>
        <input aria-label="Max Snapshots Per Deck"
          type="number"
          className="admin-setting-number"
          min="0"
          max="1000"
          value={settings.max_snapshots_per_deck || '25'}
          onChange={e => setSettings(prev => ({ ...prev, max_snapshots_per_deck: e.target.value }))}
          onBlur={e => handleNumericSetting('max_snapshots_per_deck', e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') handleNumericSetting('max_snapshots_per_deck', e.target.value); }}
        />
      </div>

      <div className="admin-setting-row">
        <div>
          <div className="admin-setting-label">Max Locked Snapshots Per Deck</div>
          <div className="admin-setting-desc">
            Users can lock snapshots to prevent auto-pruning. Set to 0 for unlimited locks.
          </div>
        </div>
        <input aria-label="Max Locked Snapshots Per Deck"
          type="number"
          className="admin-setting-number"
          min="0"
          max="1000"
          value={settings.max_locked_per_deck || '5'}
          onChange={e => setSettings(prev => ({ ...prev, max_locked_per_deck: e.target.value }))}
          onBlur={e => handleNumericSetting('max_locked_per_deck', e.target.value)}
          onKeyDown={e => { if (e.key === 'Enter') handleNumericSetting('max_locked_per_deck', e.target.value); }}
        />
      </div>
    </div>
  );
}
