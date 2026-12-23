// Header logo of this installation, read from BRANDING_DIR/header-logo.svg (backend/lib/branding.ts) and
// sent to the frontend in /api/app-config. Null = no logo file, the header shows the default wordmark.
export interface HeaderLogo {
  /** Served by the backend; the file itself lives in the installation's config repo branch. */
  url: string;
  /** width / height from the SVG's viewBox: the logo is drawn as a CSS mask, which has no intrinsic size. */
  aspectRatio: number;
  /** Accessible name (the logo is the home link). */
  label: string;
}

export function isHeaderLogo(value: unknown): value is HeaderLogo {
  if (!value || typeof value !== 'object') return false;
  const v = value as Record<string, unknown>;
  return typeof v.url === 'string' && v.url.startsWith('/')
    && typeof v.aspectRatio === 'number' && Number.isFinite(v.aspectRatio) && v.aspectRatio > 0
    && typeof v.label === 'string' && v.label.length > 0;
}
