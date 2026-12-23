import fs from 'fs';
import os from 'os';
import path from 'path';
import { HEADER_LOGO_URL, loadHeaderLogo, resolveBrandingDir, resolveLandingFile, svgAspectRatio } from '../lib/branding';

describe('installation branding (BRANDING_DIR)', () => {
  let dir: string;
  const publicDir = path.join(__dirname, '../../frontend/public');

  beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'branding-')); });
  afterEach(() => { fs.rmSync(dir, { recursive: true, force: true }); });

  it('treats an unset or blank BRANDING_DIR as none', () => {
    expect(resolveBrandingDir(undefined)).toBeNull();
    expect(resolveBrandingDir('  ')).toBeNull();
    expect(resolveBrandingDir('/srv/branding')).toBe(path.resolve('/srv/branding'));
  });

  it('falls back to the neutral landing page that ships in the image', () => {
    const fallback = path.join(publicDir, 'landing', 'default.html');
    expect(fs.existsSync(fallback)).toBe(true);
    expect(resolveLandingFile(null, publicDir)).toBe(fallback);
    expect(resolveLandingFile(dir, publicDir)).toBe(fallback);
    expect(resolveLandingFile(path.join(dir, 'missing'), publicDir)).toBe(fallback);
  });

  it("serves the installation's own landing.html when mounted", () => {
    fs.writeFileSync(path.join(dir, 'landing.html'), '<p>own</p>');
    expect(resolveLandingFile(dir, publicDir)).toBe(path.join(dir, 'landing.html'));
  });

  it('ships no installation-specific landing page in the image', () => {
    expect(fs.readdirSync(path.join(publicDir, 'landing'))).toEqual(['default.html']);
  });

  it('reads the aspect ratio from the viewBox, else width/height', () => {
    expect(svgAspectRatio('<svg viewBox="5 8 114 41">')).toBeCloseTo(114 / 41);
    expect(svgAspectRatio("<svg viewBox='0,0,200,50'>")).toBe(4);
    expect(svgAspectRatio('<svg width="90" height="30">')).toBe(3);
    expect(svgAspectRatio('<svg>')).toBeNull();
  });

  it('has no header logo without the file, and describes it when present', () => {
    expect(loadHeaderLogo(null, 'X')).toBeNull();
    expect(loadHeaderLogo(dir, 'X')).toBeNull();
    fs.writeFileSync(path.join(dir, 'header-logo.svg'), '<svg viewBox="0 0 120 40"></svg>');
    expect(loadHeaderLogo(dir, 'zuerich repair')).toEqual({ url: HEADER_LOGO_URL, aspectRatio: 3, label: 'zuerich repair' });
    expect(loadHeaderLogo(dir, null)?.label).toBe('Startseite');
  });
});
