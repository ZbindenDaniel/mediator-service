// Header wordmark per deployment (HEADER_LOGO). Shared so the backend can reject an unknown name at
// startup and the frontend must supply the drawing for every name (components/HeaderLogo.tsx).
export const HEADER_LOGO_NAMES = ['zuerich-repair'] as const;

export type HeaderLogoName = typeof HEADER_LOGO_NAMES[number];

export function isHeaderLogoName(value: unknown): value is HeaderLogoName {
  return (HEADER_LOGO_NAMES as readonly unknown[]).includes(value);
}
