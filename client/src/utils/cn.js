/**
 * Joins conditional class names. Dependency-free on purpose: the whole app's
 * class logic fits in twelve lines and adds nothing to the bundle.
 */
export function cn(...values) {
  const classes = [];
  for (const value of values) {
    if (!value) continue;
    if (typeof value === 'string') classes.push(value);
    else if (Array.isArray(value)) classes.push(cn(...value));
    else if (typeof value === 'object') {
      for (const [key, active] of Object.entries(value)) {
        if (active) classes.push(key);
      }
    }
  }
  return classes.join(' ');
}
