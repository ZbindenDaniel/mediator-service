import React from 'react';
import { getHeaderLogo } from '../data/headerLogo';

/** The installation's logo (BRANDING_DIR/header-logo.svg), or the revamp-IT wordmark when none is mounted. */
export default function HeaderLogo() {
  const logo = getHeaderLogo();
  if (!logo) return <>rrrevamp_____</>;
  // A CSS mask filled with currentColor rather than an <img>: the logo follows the theme like the text
  // wordmark, so a dark customer file doesn't vanish on the dark header. The mask has no intrinsic size,
  // hence the aspect ratio from the file's viewBox.
  const mask = `url("${logo.url}") center / contain no-repeat`;
  return (
    <span
      className="header-logo header-logo--mask"
      role="img"
      aria-label={logo.label}
      style={{ aspectRatio: String(logo.aspectRatio), WebkitMask: mask, mask }}
    />
  );
}
