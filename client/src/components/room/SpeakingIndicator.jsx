import { useMemo } from 'react';

/**
 * Phase 8: Speaking Indicator
 * Animated bars that visualize the audio level from WebRTC stats.
 * Only shows when participant is actively speaking (audioLevel > threshold).
 */
const BAR_HEIGHTS = {
  sm: [4, 6, 8],
  md: [5, 8, 11, 14, 17],
};

export function SpeakingIndicator({ audioLevel = 0, className = '', size = 'md' }) {
  const isSpeaking = audioLevel > 0.01;
  const barCount = size === 'sm' ? 3 : 5;
  const barWidth = size === 'sm' ? 2 : 3;

  const bars = useMemo(() => {
    if (!isSpeaking) return [];
    const heights = BAR_HEIGHTS[size] || BAR_HEIGHTS.md;
    const normalized = Math.min(audioLevel * 3, 1);
    const activeBars = Math.max(1, Math.ceil(normalized * barCount));
    return Array.from({ length: barCount }, (_, i) => ({
      active: i < activeBars,
      height: heights[i] || heights[heights.length - 1],
    }));
  }, [audioLevel, barCount, isSpeaking, size]);

  if (!isSpeaking) return null;

  return (
    <div
      className={`inline-flex items-end gap-0.5 ${className}`}
      aria-label="Speaking"
      role="img"
    >
      {bars.map(({ active, height }, i) => (
        <span
          key={i}
          className={`rounded ${active ? 'bg-accent animate-pulse' : 'bg-border-strong'} transition-all duration-100`}
          style={{
            width: `${barWidth}px`,
            height: `${height}px`,
            animationDelay: active ? `${i * 50}ms` : '0ms',
          }}
        />
      ))}
    </div>
  );
}