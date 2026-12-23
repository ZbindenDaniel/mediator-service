import { isHeaderLogo } from '../../../models/header-logo';
import type { HeaderLogo } from '../../../models/header-logo';

// The installation's header logo, from GET /api/app-config (loaded at boot by FeaturesProvider,
// which holds rendering until then). Module registry like shelfLocations.ts: set once, never changes.
let headerLogo: HeaderLogo | null = null;

export function getHeaderLogo(): HeaderLogo | null {
  return headerLogo;
}

export function setHeaderLogo(value: unknown): void {
  headerLogo = isHeaderLogo(value) ? value : null;
}
