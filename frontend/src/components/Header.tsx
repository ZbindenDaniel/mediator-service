import React, { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { getUser, setUser as persistUser } from '../lib/user';
import { getSimpleMode, setSimpleMode } from '../lib/simpleMode';
import UserSettingsDialog from './UserSettingsDialog';
import { useIdentity } from '../context/IdentityContext';
import { Feature } from '../context/FeaturesContext';
import { GoArchive, GoListUnordered, GoPlus, GoLog, GoSearch, GoHash, GoTools, GoQuestion, GoPerson, GoChevronDown, GoHubot, GoGraph } from 'react-icons/go';
// Octicons has no truck; Lucide's outline style matches the other nav icons.
import { LuTruck } from 'react-icons/lu';
import { logError } from '../utils/logger';
import { usePanelContext } from '../context/PanelContext';
import type { Item } from '../../../models';
import QrScanButton from './QrScanButton';
import { matchingPartNumbers, tokenizeSearch } from '../lib/itemSearch';
import HeaderLogo from './HeaderLogo';

type SearchResult =
  | { type: 'item'; item: Item }
  | { type: 'box'; id: string; locationId?: string | null; label?: string | null };

function resolveDirectTarget(term: string): { type: 'item' | 'box'; id: string } | null {
  const t = term.trim();
  if (!t) return null;
  const prefix = t.slice(0, 2).toUpperCase();
  if (prefix === 'I-') return { type: 'item', id: t };
  if (prefix === 'B-' || prefix === 'S-' || prefix === 'U-') return { type: 'box', id: t };
  return null;
}

// TODO(filter-indicator): Surface stored filter state changes in the header and allow quick reset.
// TODO(filter-indicator-accessibility): Validate whether deep-link filter color needs a text label for screen-reader parity.
export default function Header() {
  const navigate = useNavigate();
  const { setCreateMode, setEntity, setMobileShowDetail } = usePanelContext();
  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<SearchResult[]>([]);
  const [isSearchOpen, setIsSearchOpen] = useState(false);
  const [isSearching, setIsSearching] = useState(false);
  const searchFormRef = useRef<HTMLFormElement | null>(null);
  const [user, setUserState] = useState(() => getUser().trim());
  const [settingsOpen, setSettingsOpen] = useState(false);
  const identity = useIdentity();
  // Without a login (Basic Auth) the admin page keeps its own password gate, so the link stays.
  const partHits = (item: Item) => matchingPartNumbers(item, tokenizeSearch(searchQuery));
  const showAdminLink = !identity.authenticated || identity.isPlatformAdmin;
  const [navOpen, setNavOpen] = useState(false);
  const navRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    setUserState(getUser().trim());
  }, []);

  // Close hamburger nav on outside click
  useEffect(() => {
    if (!navOpen) return;
    const handlePointerDown = (e: PointerEvent) => {
      if (navRef.current && !navRef.current.contains(e.target as Node)) {
        setNavOpen(false);
      }
    };
    window.addEventListener('pointerdown', handlePointerDown);
    return () => window.removeEventListener('pointerdown', handlePointerDown);
  }, [navOpen]);

  // Close hamburger nav on Escape
  useEffect(() => {
    if (!navOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setNavOpen(false);
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [navOpen]);

  // Close search dropdown on outside click
  useEffect(() => {
    if (!isSearchOpen) return;
    const handlePointerDown = (e: PointerEvent) => {
      if (searchFormRef.current && !searchFormRef.current.contains(e.target as Node)) {
        setIsSearchOpen(false);
      }
    };
    window.addEventListener('pointerdown', handlePointerDown);
    return () => window.removeEventListener('pointerdown', handlePointerDown);
  }, [isSearchOpen]);

  // Close search dropdown on Escape
  useEffect(() => {
    if (!isSearchOpen) return;
    const handleKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setIsSearchOpen(false);
    };
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  }, [isSearchOpen]);

  const runSearch = useCallback(async (term: string) => {
    const t = term.trim();
    if (!t) return;

    // Direct ID navigation — no API call needed
    const direct = resolveDirectTarget(t);
    if (direct) {
      setSearchQuery('');
      setIsSearchOpen(false);
      setEntity(direct.type, direct.id);
      navigate(direct.type === 'item' ? '/items' : '/boxes');
      return;
    }

    setIsSearching(true);
    setSearchResults([]);
    setIsSearchOpen(true);
    try {
      const res = await fetch(`/api/search?term=${encodeURIComponent(t)}`);
      if (!res.ok) {
        logError('Header search HTTP error', new Error(`status ${res.status}`), { term: t });
        return;
      }
      const data = await res.json() as { items?: Item[]; boxes?: Array<{ BoxID: string; LocationId?: string | null; Label?: string | null }> };
      const next: SearchResult[] = [];
      (data.items ?? []).forEach((item) => next.push({ type: 'item', item }));
      (data.boxes ?? []).forEach((b) => next.push({ type: 'box', id: b.BoxID, locationId: b.LocationId, label: b.Label }));
      setSearchResults(next);
      setIsSearchOpen(true);
    } catch (err) {
      logError('Header search failed', err, { term: t });
    } finally {
      setIsSearching(false);
    }
  }, [navigate, setEntity]);

  const handleSearchSubmit = useCallback((event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    void runSearch(searchQuery);
  }, [runSearch, searchQuery]);

  const handleResultClick = useCallback((result: SearchResult) => {
    setIsSearchOpen(false);
    setSearchQuery('');
    if (result.type === 'item') {
      setEntity('item', result.item.ItemUUID);
      navigate('/items');
    } else {
      setEntity('box', result.id);
      navigate('/boxes');
    }
  }, [navigate, setEntity]);

  const handleUserClick = useCallback(() => {
    setSettingsOpen(true);
  }, []);

  const handleSettingsSave = useCallback((username: string, simpleMode: boolean) => {
    if (username && username !== user) {
      persistUser(username);
      setUserState(username);
    }
    setSimpleMode(simpleMode);
    setSettingsOpen(false);
  }, [user]);

  return (
    <header className="header">
      <div className="left">
        <h1><a id="homelink" href="/"><HeaderLogo /></a></h1>
        {!identity.isViewer && <nav className="header-nav" aria-label="Hauptnavigation" ref={navRef}>
          {/* Hamburger toggle — visible only on mobile */}
          <button
            type="button"
            className="header-nav__icon-btn header-nav__hamburger mobile-only"
            aria-label="Navigation öffnen"
            aria-expanded={navOpen}
            title="Navigation"
            onClick={() => setNavOpen((v) => !v)}
          >
            <GoHash aria-hidden="true" />
          </button>

          {/* Nav items — always visible on desktop, toggled on mobile.
              simple-keep marks the items kept in simple mode; unmarked items
              (Unkatalogisiert, Administration) are hidden, and any future nav item
              is hidden by default until it opts in with simple-keep. */}
          <div className={`header-nav__items${navOpen ? ' header-nav__items--open' : ''}`}>
            <button
              type="button"
              className="header-nav__icon-btn simple-keep"
              aria-label="Artikel erfassen"
              title="Artikel erfassen"
              onClick={() => { setNavOpen(false); setCreateMode('item'); navigate('/items'); }}
            >
              <GoPlus aria-hidden="true" />
            </button>
            <Link to="/items" className="simple-keep" aria-label="Artikelliste" title="Artikelliste" onClick={() => { setNavOpen(false); setMobileShowDetail(false); }}>
              <GoListUnordered aria-hidden="true" />
            </Link>
            <Link to="/boxes" className="simple-keep" aria-label="Behälter" title="Behälterliste" onClick={() => { setNavOpen(false); setMobileShowDetail(false); }}>
              <GoArchive aria-hidden="true" />
            </Link>
            <Feature name="agentic">
              <Link to="/ki" className="simple-keep" aria-label="KI-Läufe" title="KI-Läufe" onClick={() => { setNavOpen(false); setMobileShowDetail(false); }}>
                <GoHubot aria-hidden="true" />
              </Link>
            </Feature>
            <Feature name="statistics">
              <Link to="/stats" aria-label="Statistiken" title="Statistiken" onClick={() => { setNavOpen(false); setMobileShowDetail(false); }}>
                <GoGraph aria-hidden="true" />
              </Link>
            </Feature>
            <Feature name="logs">
              <Link to="/activities" className="simple-keep" aria-label="Aktivitäten" title="Aktivitäten" onClick={() => { setNavOpen(false); setMobileShowDetail(false); }}>
                <GoLog aria-hidden="true" />
              </Link>
            </Feature>
            <Feature name="stubs">
              <Link to="/unkatalogisiert" aria-label="Unkatalogisiert" title="Unkatalogisiert" onClick={() => { setNavOpen(false); setMobileShowDetail(false); }}>
                <LuTruck aria-hidden="true" />
              </Link>
            </Feature>
            {showAdminLink && (
              <Link to="/admin" aria-label="Administration" title="Administration" onClick={() => { setNavOpen(false); setMobileShowDetail(false); }}>
                <GoTools aria-hidden="true" />
              </Link>
            )}
            <Feature name="help">
              <Link to="/hilfe" className="simple-keep" aria-label="Hilfe" title="Hilfe" onClick={() => { setNavOpen(false); setMobileShowDetail(false); }}>
                <GoQuestion aria-hidden="true" />
              </Link>
            </Feature>
            <QrScanButton callback="NavigateToEntity" className="header-nav__icon-btn simple-keep" label="QR-Code scannen" />
          </div>
          <form
            className="header-search"
            onSubmit={handleSearchSubmit}
            role="search"
            ref={searchFormRef}
          >
            <label htmlFor="header-search-input" className="visually-hidden">Suchen</label>
            <input
              id="header-search-input"
              type="search"
              className="header-search__input"
              placeholder="Suchen…"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              aria-label="Suchen"
              aria-expanded={isSearchOpen}
              aria-autocomplete="list"
              autoComplete="off"
            />
            <button type="submit" className="header-search__btn" aria-label="Suche starten" title="Suche starten">
              <GoSearch aria-hidden="true" />
            </button>
            {isSearchOpen && (
              <div className="header-search__dropdown" role="listbox" aria-label="Suchergebnisse">
                {isSearching && (
                  <div className="header-search__dropdown-status">Suche läuft…</div>
                )}
                {!isSearching && searchResults.length === 0 && (
                  <div className="header-search__dropdown-status">Keine Ergebnisse.</div>
                )}
                {searchResults.map((result, idx) => (
                  result.type === 'item' ? (
                    <button
                      key={result.item.ItemUUID}
                      type="button"
                      className="header-search__result"
                      role="option"
                      onClick={() => handleResultClick(result)}
                    >
                      <span className="header-search__result-pill">{result.item.Artikel_Nummer || '—'}</span>
                      <span className="header-search__result-desc">{result.item.Artikelbeschreibung || ''}
                        {partHits(result.item).length > 0 && <span className="part-hit">Teil {partHits(result.item).join(', ')}</span>}
                      </span>
                    </button>
                  ) : (
                    <button
                      key={`box-${result.id}-${idx}`}
                      type="button"
                      className="header-search__result"
                      role="option"
                      onClick={() => handleResultClick(result)}
                    >
                      <span className="header-search__result-pill mono">{result.id}</span>
                      <span className="header-search__result-desc muted">{result.label ?? result.locationId ?? ''}</span>
                    </button>
                  )
                ))}
              </div>
            )}
          </form>
        </nav>}
        {identity.isViewer && (
          // Customers have no nav and /api/search is staff-only (it also finds boxes), so their search
          // filters the item list they may see, through the list's own ?q= parameter.
          <form
            className="header-search"
            role="search"
            onSubmit={(e) => {
              e.preventDefault();
              const term = searchQuery.trim();
              navigate(term ? `/items?q=${encodeURIComponent(term)}` : '/items');
            }}
          >
            <label htmlFor="header-search-input" className="visually-hidden">Artikel suchen</label>
            <input
              id="header-search-input"
              type="search"
              className="header-search__input"
              placeholder="Artikel suchen…"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              aria-label="Artikel suchen"
              autoComplete="off"
            />
            <button type="submit" className="header-search__btn" aria-label="Suche starten" title="Suche starten">
              <GoSearch aria-hidden="true" />
            </button>
          </form>
        )}
      </div>
      <div className="right">
        {/* A real button on single click: the double-click <div> was invisible as a control and
            unreachable by keyboard, but it's the only way to settings, theme and logout. */}
        <button
          type="button"
          className="header-user"
          onClick={handleUserClick}
          aria-haspopup="dialog"
          aria-expanded={settingsOpen}
          title="Benutzereinstellungen"
        >
          <GoPerson aria-hidden="true" />
          <span className="header-user__name">{user || 'Benutzer'}</span>
          <GoChevronDown aria-hidden="true" className="header-user__chevron" />
        </button>
      </div>
      {settingsOpen && (
        <UserSettingsDialog
          currentUser={user}
          currentSimpleMode={getSimpleMode()}
          onSave={handleSettingsSave}
          onCancel={() => setSettingsOpen(false)}
        />
      )}
    </header>
  );
}
