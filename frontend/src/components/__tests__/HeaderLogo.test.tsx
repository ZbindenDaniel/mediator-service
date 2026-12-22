import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import HeaderLogo from '../HeaderLogo';
import { setHeaderLogo } from '../../data/headerLogo';
import { HEADER_LOGO_NAMES } from '../../../../models/header-logo';
import { resolveHeaderLogo } from '../../../../backend/config';

afterEach(() => setHeaderLogo(null));

describe('header logo', () => {
  it('shows the revamp wordmark without a configured (or with an unknown) logo', () => {
    for (const value of [undefined, null, 'nope']) {
      setHeaderLogo(value);
      expect(renderToStaticMarkup(<HeaderLogo />)).toBe('rrrevamp_____');
    }
  });

  it('draws every known logo with an accessible name (it is the home link)', () => {
    for (const name of HEADER_LOGO_NAMES) {
      setHeaderLogo(name);
      expect(renderToStaticMarkup(<HeaderLogo />)).toMatch(/^<svg[^>]*aria-label="[^"]+"/);
    }
  });

  it('HEADER_LOGO: blank is the default, known names pass, unknown ones warn', () => {
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => {});
    expect(resolveHeaderLogo(undefined)).toBeNull();
    expect(resolveHeaderLogo(' Zuerich-Repair ')).toBe('zuerich-repair');
    expect(warn).not.toHaveBeenCalled();
    expect(resolveHeaderLogo('zurich')).toBeNull();
    expect(warn).toHaveBeenCalled();
    warn.mockRestore();
  });
});
