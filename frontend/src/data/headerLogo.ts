import { isHeaderLogoName } from '../../../models/header-logo';
import type { HeaderLogoName } from '../../../models/header-logo';

// Which customer logo the header shows, from GET /api/app-config (loaded at boot by FeaturesProvider,
// which holds rendering until then). Module registry like shelfLocations.ts: set once, never changes.
let headerLogo: HeaderLogoName | null = null;

export function getHeaderLogo(): HeaderLogoName | null {
  return headerLogo;
}

export function setHeaderLogo(name: unknown): void {
  headerLogo = isHeaderLogoName(name) ? name : null;
}
