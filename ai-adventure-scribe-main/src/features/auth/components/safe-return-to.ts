/** A return destination from the address bar, as a path on our own site, or null. */
export function safeReturnTo(value: string | null): string | null {
  if (!value || !value.startsWith('/') || value.startsWith('//')) return null;

  try {
    const parsed = new URL(value, window.location.origin);
    if (parsed.origin !== window.location.origin) return null;
    const path = `${parsed.pathname}${parsed.search}${parsed.hash}`;
    // `/.//host` parses to the path `//host`, which the browser reads as another site.
    return path.startsWith('//') ? null : path;
  } catch {
    return null;
  }
}
