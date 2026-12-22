import fs from 'fs';
import path from 'path';
import { DEFAULT_LANDING_PAGE, resolveLandingPage } from '../config';

describe('LANDING_PAGE resolution', () => {
  it('defaults to the revamp page when unset or blank', () => {
    expect(resolveLandingPage(undefined)).toBe(DEFAULT_LANDING_PAGE);
    expect(resolveLandingPage('   ')).toBe(DEFAULT_LANDING_PAGE);
  });

  it('accepts a page name, trimmed and lower-cased', () => {
    expect(resolveLandingPage(' Catalogue ')).toBe('catalogue');
    expect(resolveLandingPage('my-shop-2')).toBe('my-shop-2');
  });

  it('falls back to the default for anything that is not a bare name', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    for (const raw of ['../index', 'catalogue.html', '/etc/passwd', 'a/b', 'name with space']) {
      expect(resolveLandingPage(raw)).toBe(DEFAULT_LANDING_PAGE);
    }
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });

  it('ships a page for every installation the compose files name', () => {
    const dir = path.join(__dirname, '../../frontend/public/landing');
    for (const name of [DEFAULT_LANDING_PAGE, 'catalogue']) {
      expect(fs.existsSync(path.join(dir, `${name}.html`))).toBe(true);
    }
  });
});
