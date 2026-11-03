import { useState, useEffect } from 'react';
import { Icon } from '../ui/Icon';
import { Button } from '../ui/Button';

/**
 * Phase 8: Meeting Settings Panel (host only)
 * Lets the host update title, capacity, lock room, and participant permissions.
 */
export function MeetingSettingsPanel({ meeting, isHost, isLocked, onUpdateSettings, onLockMeeting, onClose }) {
  const [title, setTitle] = useState(meeting?.title ?? '');
  const [capacity, setCapacity] = useState(meeting?.capacity ?? '');
  const [canChat, setCanChat] = useState(meeting?.permissions?.canChat ?? true);
  const [canReact, setCanReact] = useState(meeting?.permissions?.canReact ?? true);
  const [canShareScreen, setCanShareScreen] = useState(meeting?.permissions?.canShareScreen ?? true);
  const [saving, setSaving] = useState(false);
  const [lockBusy, setLockBusy] = useState(false);
  const [savedAt, setSavedAt] = useState(null);

  // Sync from props when they change (via socket)
  useEffect(() => {
    setTitle(meeting?.title ?? '');
    setCapacity(meeting?.capacity ?? '');
    setCanChat(meeting?.permissions?.canChat ?? true);
    setCanReact(meeting?.permissions?.canReact ?? true);
    setCanShareScreen(meeting?.permissions?.canShareScreen ?? true);
  }, [meeting]);

  const updateSettingImmediate = async (patch) => {
    setSaving(true);
    try {
      await onUpdateSettings?.(patch);
      setSavedAt(new Date());
    } finally {
      setSaving(false);
    }
  };

  const handleTitleBlur = () => {
    if (title.trim() && title.trim() !== meeting?.title) {
      updateSettingImmediate({ title: title.trim() });
    }
  };

  const handleCapacityChange = (val) => {
    setCapacity(val);
    const cap = val === '' ? null : Number(val);
    if (cap !== (meeting?.capacity ?? null)) {
      updateSettingImmediate({ capacity: cap });
    }
  };

  const handlePermissionToggle = (key, currentVal, setter) => {
    const newVal = !currentVal;
    setter(newVal);
    const perms = {
      canChat: key === 'canChat' ? newVal : canChat,
      canReact: key === 'canReact' ? newVal : canReact,
      canShareScreen: key === 'canShareScreen' ? newVal : canShareScreen,
    };
    updateSettingImmediate({ permissions: perms });
  };

  const handleLockToggle = async () => {
    setLockBusy(true);
    await onLockMeeting?.(!isLocked);
    setLockBusy(false);
  };

  if (!isHost) return null;

  return (
    <div className="flex h-full w-full flex-col bg-surface border-l border-border-subtle">
      {/* Header */}
      <div className="flex items-center justify-between border-b border-border-subtle px-3.5 py-3">
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={onClose}
            className="sm:hidden -ml-1 rounded-lg p-1.5 text-ink-muted hover:bg-surface-overlay hover:text-ink active:scale-95 transition-all"
            aria-label="Back to meeting"
          >
            <Icon name="chevronLeft" size={20} />
          </button>
          <Icon name="settings" size={18} className="text-accent" />
          <h2 className="text-sm font-semibold text-ink">Meeting Settings</h2>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg p-1.5 text-ink-muted hover:bg-surface-overlay hover:text-ink active:scale-95 transition-all"
          aria-label="Close panel"
        >
          <Icon name="close" size={18} />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-5">
        {/* Title */}
        <div>
          <label className="block text-xs font-medium text-ink-muted mb-1.5">Meeting Title</label>
          <input
            type="text"
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            onBlur={handleTitleBlur}
            onKeyDown={(e) => {
              if (e.key === 'Enter') e.currentTarget.blur();
            }}
            maxLength={120}
            className="w-full rounded-lg bg-surface-overlay border border-border-subtle px-3 py-2 text-sm text-ink placeholder-ink-muted focus:outline-none focus:border-accent transition-colors"
            placeholder="Enter meeting title"
          />
          <p className="mt-1 text-[11px] text-ink-muted text-right">{title.length}/120</p>
        </div>

        {/* Capacity */}
        <div>
          <label className="block text-xs font-medium text-ink-muted mb-1.5">Max Participants</label>
          <select
            value={capacity ?? ''}
            onChange={(e) => handleCapacityChange(e.target.value)}
            className="w-full rounded-lg bg-surface-overlay border border-border-subtle px-3 py-2 text-sm text-ink focus:outline-none focus:border-accent transition-colors cursor-pointer"
          >
            <option value="">Unlimited (Default)</option>
            <option value="4">4 participants</option>
            <option value="8">8 participants</option>
            <option value="16">16 participants</option>
            <option value="32">32 participants</option>
            <option value="50">50 participants</option>
            <option value="100">100 participants</option>
          </select>
        </div>

        {/* Permissions */}
        <div>
          <div className="flex items-center justify-between mb-2">
            <p className="text-xs font-medium text-ink-muted">Participant Permissions</p>
            {saving ? (
              <span className="text-[10px] text-ink-muted flex items-center gap-1 animate-pulse">
                <span className="h-1.5 w-1.5 rounded-full bg-accent" />
                Updating...
              </span>
            ) : savedAt ? (
              <span className="text-[10px] text-success flex items-center gap-1">
                ✓ Auto-saved
              </span>
            ) : null}
          </div>
          <div className="space-y-2">
            {[
              { key: 'canChat', label: 'Allow Chat', value: canChat, setter: setCanChat },
              { key: 'canReact', label: 'Allow Reactions', value: canReact, setter: setCanReact },
              { key: 'canShareScreen', label: 'Allow Screen Share', value: canShareScreen, setter: setCanShareScreen },
            ].map(({ key, label, value, setter }) => (
              <label
                key={label}
                onClick={() => handlePermissionToggle(key, value, setter)}
                className="flex items-center justify-between rounded-lg px-3 py-2.5 bg-surface-overlay cursor-pointer hover:bg-surface-raised transition-colors border border-transparent hover:border-border-subtle"
              >
                <span className="text-sm font-medium text-ink">{label}</span>
                <div
                  role="switch"
                  aria-checked={value}
                  className={`relative h-5 w-9 rounded-full transition-colors duration-200 pointer-events-none ${value ? 'bg-accent' : 'bg-border-strong'}`}
                >
                  <span className={`absolute top-0.5 left-0.5 h-4 w-4 rounded-full bg-white shadow transition-transform duration-200 ${value ? 'translate-x-4' : 'translate-x-0'}`} />
                </div>
              </label>
            ))}
          </div>
        </div>

        {/* Lock Meeting */}
        <div className="border-t border-border-subtle pt-4">
          <p className="text-xs font-medium text-ink-muted mb-2">Room Access</p>
          <button
            type="button"
            onClick={handleLockToggle}
            disabled={lockBusy}
            className={`flex w-full items-center justify-between rounded-lg px-3 py-2.5 transition-colors ${isLocked ? 'bg-warning/10 border border-warning/30' : 'bg-surface-overlay border border-border-subtle hover:bg-canvas/50'}`}
          >
            <div className="flex items-center gap-2">
              <Icon name={isLocked ? 'lock' : 'unlock'} size={15} className={isLocked ? 'text-warning' : 'text-ink-muted'} />
              <span className="text-sm font-medium text-ink">{isLocked ? 'Room is Locked' : 'Lock Room'}</span>
            </div>
            <span className="text-[11px] text-ink-muted">{isLocked ? 'No new participants' : 'Allow new joins'}</span>
          </button>
          {isLocked && (
            <p className="mt-1.5 text-[11px] text-warning">New participants cannot join while the room is locked.</p>
          )}
        </div>
      </div>
    </div>
  );
}
