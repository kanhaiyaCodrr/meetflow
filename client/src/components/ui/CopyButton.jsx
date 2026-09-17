import { useEffect, useRef, useState } from 'react';
import { copyText } from '../../utils/clipboard';
import { Button } from './Button';

/**
 * Copy-to-clipboard button that reports the outcome inline.
 *
 * The "failed" state is not theoretical: `navigator.clipboard` needs a secure
 * context, so on a plain-http origin the promise rejects. Saying "Copy manually"
 * beats a button that silently does nothing.
 */
export function CopyButton({ value, label = 'Copy link', copiedLabel = 'Copied', size = 'sm', variant = 'secondary', className }) {
  const [state, setState] = useState('idle');
  const timer = useRef(null);

  useEffect(() => () => clearTimeout(timer.current), []);

  async function handleClick() {
    const ok = await copyText(value);
    setState(ok ? 'copied' : 'failed');
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setState('idle'), ok ? 1800 : 4000);
  }

  const icon = state === 'copied' ? 'check' : state === 'failed' ? 'alert' : 'copy';
  const text = state === 'copied' ? copiedLabel : state === 'failed' ? 'Press Ctrl/⌘+C' : label;

  return (
    <Button
      variant={variant}
      size={size}
      icon={icon}
      onClick={handleClick}
      className={className}
      aria-live="polite"
      title={value}
    >
      {text}
    </Button>
  );
}
