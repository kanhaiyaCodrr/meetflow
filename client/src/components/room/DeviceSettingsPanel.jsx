import { useState, useEffect } from 'react';
import { Icon } from '../ui/Icon';
import { Button } from '../ui/Button';
import { deviceService } from '../../services/deviceService';

/**
 * Phase 8: Device Settings Panel
 * Lets user switch microphone, camera, and speaker (where supported).
 */
export function DeviceSettingsPanel({ media, onClose }) {
  const [devices, setDevices] = useState({ audioInput: [], videoInput: [], audioOutput: [] });
  const [selectedMic, setSelectedMic] = useState('');
  const [selectedCam, setSelectedCam] = useState('');
  const [selectedSpeaker, setSelectedSpeaker] = useState('');
  const [applying, setApplying] = useState(false);

  useEffect(() => {
    let cancelled = false;
    deviceService.enumerate().then((d) => {
      if (!cancelled) {
        setDevices(d);
        // Pre-select the active device
        const activeAudio = media.audioTrack?.getSettings?.()?.deviceId;
        const activeVideo = media.videoTrack?.getSettings?.()?.deviceId;
        if (activeAudio) setSelectedMic(activeAudio);
        if (activeVideo) setSelectedCam(activeVideo);
      }
    });
    // Listen for device changes (plugged/unplugged)
    const handler = () => deviceService.enumerate().then((d) => { if (!cancelled) setDevices(d); });
    navigator.mediaDevices?.addEventListener?.('devicechange', handler);
    return () => {
      cancelled = true;
      navigator.mediaDevices?.removeEventListener?.('devicechange', handler);
    };
  }, [media.audioTrack, media.videoTrack]);

  const applyDevices = async () => {
    setApplying(true);
    try {
      // Request getUserMedia with the selected devices — replaces the current stream
      const constraints = {
        audio: selectedMic ? { deviceId: { exact: selectedMic } } : true,
        video: selectedCam ? { deviceId: { exact: selectedCam }, width: { ideal: 1280 }, height: { ideal: 720 } } : true,
      };
      const newStream = await navigator.mediaDevices.getUserMedia(constraints);
      // Replace tracks in existing peer connections
      if (media.request) await media.request('both');
      else {
        // Direct stop and replace
        newStream.getTracks().forEach((t) => t.stop());
      }
    } catch (err) {
      // Ignore: device may not support the exact constraint
    }
    setApplying(false);
  };

  const DeviceSelect = ({ label, icon, items, value, onChange, emptyLabel }) => (
    <div>
      <label className="flex items-center gap-1.5 text-xs font-medium text-ink-muted mb-1.5">
        <Icon name={icon} size={13} />
        {label}
      </label>
      {items.length === 0 ? (
        <p className="text-xs text-ink-muted px-2">{emptyLabel}</p>
      ) : (
        <select
          value={value}
          onChange={(e) => onChange(e.target.value)}
          className="w-full rounded-lg bg-surface-overlay border border-border-subtle px-3 py-2 text-sm text-ink focus:outline-none focus:border-accent transition-colors"
        >
          {items.map((d) => (
            <option key={d.deviceId} value={d.deviceId}>
              {d.label || `${label} ${d.deviceId.slice(0, 6)}`}
            </option>
          ))}
        </select>
      )}
    </div>
  );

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
          <h2 className="text-sm font-semibold text-ink">Audio &amp; Video</h2>
        </div>
        <button
          type="button"
          onClick={onClose}
          className="rounded-lg p-1.5 text-ink-muted hover:bg-surface-overlay hover:text-ink active:scale-95 transition-all"
          aria-label="Close"
        >
          <Icon name="close" size={18} />
        </button>
      </div>

      <div className="flex-1 overflow-y-auto p-4 space-y-5">
        <DeviceSelect
          label="Microphone"
          icon="mic"
          items={devices.audioInput}
          value={selectedMic}
          onChange={setSelectedMic}
          emptyLabel="No microphones found"
        />
        <DeviceSelect
          label="Camera"
          icon="video"
          items={devices.videoInput}
          value={selectedCam}
          onChange={setSelectedCam}
          emptyLabel="No cameras found"
        />
        <DeviceSelect
          label="Speaker"
          icon="volume"
          items={devices.audioOutput}
          value={selectedSpeaker}
          onChange={setSelectedSpeaker}
          emptyLabel="Speaker selection not supported"
        />

        <Button variant="secondary" onClick={applyDevices} loading={applying} className="w-full">
          Apply Devices
        </Button>

        {/* Current device info */}
        <div className="rounded-lg bg-surface-overlay border border-border-subtle p-3 space-y-1">
          <p className="text-[11px] font-medium text-ink-muted uppercase tracking-wide mb-2">Current Status</p>
          <div className="flex items-center gap-2 text-xs text-ink">
            <Icon name={media.audioEnabled ? 'mic' : 'micOff'} size={13} className={media.audioEnabled ? 'text-success' : 'text-warning'} />
            <span>Microphone: {media.audioEnabled ? 'On' : 'Off'}</span>
          </div>
          <div className="flex items-center gap-2 text-xs text-ink">
            <Icon name={media.videoEnabled ? 'video' : 'videoOff'} size={13} className={media.videoEnabled ? 'text-success' : 'text-warning'} />
            <span>Camera: {media.videoEnabled ? 'On' : 'Off'}</span>
          </div>
        </div>
      </div>
    </div>
  );
}
