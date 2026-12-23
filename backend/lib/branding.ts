import fs from 'fs';
import path from 'path';
import type { HeaderLogo } from '../../models/header-logo';

// Per-installation look (landing page, header logo). The files live in the installation's branch of the
// erfassung-configs repo and are mounted at BRANDING_DIR; the image ships none of them, so one image
// serves every installation and a text change needs no release.

export const LANDING_FILE_NAME = 'landing.html';
export const HEADER_LOGO_FILE_NAME = 'header-logo.svg';
export const HEADER_LOGO_URL = `/branding/${HEADER_LOGO_FILE_NAME}`;
const DEFAULT_ASPECT_RATIO = 3;

export function resolveBrandingDir(raw: string | undefined): string | null {
  const dir = (raw || '').trim();
  return dir ? path.resolve(dir) : null;
}

/** The installation's landing page, or the neutral one in the image (publicDir/landing/default.html). */
export function resolveLandingFile(brandingDir: string | null, publicDir: string): string {
  if (brandingDir) {
    const own = path.join(brandingDir, LANDING_FILE_NAME);
    if (fs.existsSync(own)) return own;
  }
  return path.join(publicDir, 'landing', 'default.html');
}

export function headerLogoFile(brandingDir: string | null): string | null {
  if (!brandingDir) return null;
  const file = path.join(brandingDir, HEADER_LOGO_FILE_NAME);
  return fs.existsSync(file) ? file : null;
}

/** width / height of the SVG's viewBox (or width/height attributes); null when neither is readable. */
export function svgAspectRatio(svg: string): number | null {
  const viewBox = /viewBox\s*=\s*["']\s*[-\d.eE]+[\s,]+[-\d.eE]+[\s,]+([\d.eE]+)[\s,]+([\d.eE]+)\s*["']/.exec(svg);
  const w = Number(viewBox?.[1] ?? /\bwidth\s*=\s*["']([\d.]+)/.exec(svg)?.[1]);
  const h = Number(viewBox?.[2] ?? /\bheight\s*=\s*["']([\d.]+)/.exec(svg)?.[1]);
  return w > 0 && h > 0 ? w / h : null;
}

export function loadHeaderLogo(brandingDir: string | null, label: string | null): HeaderLogo | null {
  const file = headerLogoFile(brandingDir);
  if (!file) return null;
  let aspectRatio: number | null = null;
  try {
    aspectRatio = svgAspectRatio(fs.readFileSync(file, 'utf8'));
  } catch (err) {
    console.error(`[branding] Failed to read ${file}`, err);
    return null;
  }
  if (!aspectRatio) {
    console.warn(`[branding] ${file} has no viewBox or width/height; assuming ${DEFAULT_ASPECT_RATIO}:1`);
  }
  return { url: HEADER_LOGO_URL, aspectRatio: aspectRatio ?? DEFAULT_ASPECT_RATIO, label: label || 'Startseite' };
}
