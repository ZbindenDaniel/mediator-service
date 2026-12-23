import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import HeaderLogo from '../HeaderLogo';
import { setHeaderLogo } from '../../data/headerLogo';

afterEach(() => setHeaderLogo(null));

describe('header logo', () => {
  it('shows the revamp wordmark without a (valid) configured logo', () => {
    for (const value of [undefined, null, 'zuerich-repair', { url: 'x', aspectRatio: 2, label: 'a' }, { url: '/a.svg', aspectRatio: 0, label: 'a' }]) {
      setHeaderLogo(value);
      expect(renderToStaticMarkup(<HeaderLogo />)).toBe('rrrevamp_____');
    }
  });

  it('draws the mounted logo as a masked image with an accessible name (it is the home link)', () => {
    setHeaderLogo({ url: '/branding/header-logo.svg', aspectRatio: 2.78, label: 'zuerich repair' });
    const html = renderToStaticMarkup(<HeaderLogo />);
    expect(html).toMatch(/role="img"/);
    expect(html).toMatch(/aria-label="zuerich repair"/);
    expect(html).toContain('/branding/header-logo.svg');
    expect(html).toMatch(/aspect-ratio:\s*2\.78/);
  });
});
