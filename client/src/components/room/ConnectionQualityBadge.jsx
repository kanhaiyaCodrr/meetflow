/**
 * Phase 8: Connection Quality Badge
 * Shows Good / Fair / Poor based on RTT and packet loss from WebRTC stats.
 */
const QUALITY_CONFIG = {
  good:    { label: 'Good',  color: 'text-success', bg: 'bg-success/15',  bars: 3 },
  fair:    { label: 'Fair',  color: 'text-warning', bg: 'bg-warning/15',  bars: 2 },
  poor:    { label: 'Poor',  color: 'text-danger',  bg: 'bg-danger/15',   bars: 1 },
  unknown: { label: '',      color: 'text-ink-muted', bg: 'bg-transparent', bars: 0 },
};

export function ConnectionQualityBadge({ quality = 'unknown', stats, showLabel = false, size = 'md' }) {
  const config = QUALITY_CONFIG[quality] ?? QUALITY_CONFIG.unknown;
  if (quality === 'unknown') return null;

  const barH = size === 'sm' ? ['h-1.5', 'h-2.5', 'h-3.5'] : ['h-2', 'h-3', 'h-4'];
  const w = size === 'sm' ? 'w-1' : 'w-1.5';

  const title = stats
    ? `${config.label} — ${stats.rttMs}ms RTT, ${stats.packetLoss}% loss`
    : config.label;

  return (
    <span
      className={`inline-flex items-end gap-0.5 rounded px-1 py-0.5 ${config.bg}`}
      title={title}
      aria-label={`Connection quality: ${config.label}`}
    >
      {[0, 1, 2].map((i) => (
        <span
          key={i}
          className={`${w} rounded-sm ${barH[i]} ${i < config.bars ? config.color.replace('text-', 'bg-') : 'bg-border-strong'} transition-all duration-500`}
        />
      ))}
      {showLabel && (
        <span className={`ml-1 text-[10px] font-medium ${config.color}`}>{config.label}</span>
      )}
    </span>
  );
}
