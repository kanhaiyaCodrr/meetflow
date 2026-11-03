import { useEffect, useRef, useState } from 'react';

export function ReactionsOverlay({ reactions = [] }) {
  const [activeBubbles, setActiveBubbles] = useState([]);
  // Track reaction keys that have already been handled so that past reactions
  // never replay automatically on mount or when switching between screen share and grid layout
  const processedKeysRef = useRef(null);

  if (processedKeysRef.current === null) {
    processedKeysRef.current = new Set(
      reactions.map((r) => r.key || `${r.senderName}-${r.emoji}-${r.at || ''}`)
    );
  }

  useEffect(() => {
    if (!reactions || reactions.length === 0) return;
    const latest = reactions[reactions.length - 1];
    if (!latest) return;

    const key = latest.key || `${latest.senderName}-${latest.emoji}-${latest.at || ''}`;
    if (processedKeysRef.current.has(key)) return;
    processedKeysRef.current.add(key);

    const bubbleId = `${key}-${Date.now()}-${Math.random()}`;
    const leftPercent = 20 + Math.floor(Math.random() * 60);

    const bubble = {
      id: bubbleId,
      emoji: latest.emoji,
      senderName: latest.senderName,
      left: `${leftPercent}%`,
    };

    setActiveBubbles((prev) => [...prev, bubble]);

    setTimeout(() => {
      setActiveBubbles((prev) => prev.filter((b) => b.id !== bubbleId));
    }, 2800);
  }, [reactions]);

  if (activeBubbles.length === 0) return null;

  return (
    <div className="pointer-events-none absolute inset-0 overflow-hidden z-50">
      {activeBubbles.map((bubble) => (
        <div
          key={bubble.id}
          className="absolute bottom-16 flex flex-col items-center animate-float-fade transition-all"
          style={{ left: bubble.left }}
        >
          <span className="text-3xl filter drop-shadow-md select-none">{bubble.emoji}</span>
          <span className="rounded bg-canvas/80 px-1.5 py-0.5 text-[10px] font-medium text-ink shadow-sm">
            {bubble.senderName}
          </span>
        </div>
      ))}
    </div>
  );
}
