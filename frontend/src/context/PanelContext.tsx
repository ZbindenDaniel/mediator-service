import React, {
  createContext,
  PropsWithChildren,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState
} from 'react';
import { useSearchParams, useNavigate, useLocation } from 'react-router-dom';

export type MainView = 'items' | 'boxes' | 'transports' | 'unkatalogisiert' | 'activities';

const MAIN_VIEW_PATHS: Record<MainView, string> = {
  items: '/items',
  boxes: '/boxes',
  transports: '/transports',
  unkatalogisiert: '/unkatalogisiert',
  activities: '/activities',
};

function pathToMainView(pathname: string): MainView {
  if (pathname.startsWith('/boxes')) return 'boxes';
  if (pathname.startsWith('/transports')) return 'transports';
  if (pathname.startsWith('/unkatalogisiert')) return 'unkatalogisiert';
  if (pathname.startsWith('/activities')) return 'activities';
  return 'items'; // / and /items both map to items
}

export type EntityType = 'item' | 'box' | 'transport';

// Default tab to activate when selecting an entity — avoids the legacy full-page fallback.
const DEFAULT_TAB: Record<EntityType, string> = {
  item: 'instance',
  box: 'info',
  transport: 'info',
};

export interface PanelState {
  entityType: EntityType | null;
  entityId: string | null;
  activeTab: string | null;
  multiSelection: string[] | null;
  loadRevision: number;
}

export interface PanelContextValue extends PanelState {
  setEntity: (type: EntityType, id: string) => void;
  setCreateMode: (type: EntityType) => void;
  setTab: (tab: string | null) => void;
  setMultiSelection: (ids: string[]) => void;
  clearSelection: () => void;
  clearMultiSelection: () => void;
  mainView: MainView;
  setMainView: (view: MainView, extraParams?: Record<string, string>) => void;
  mobileShowDetail: boolean;
  setMobileShowDetail: (show: boolean) => void;
  loadRevision: number;
  panelDetailLabel: string | null;
  setPanelDetailLabel: (label: string | null) => void;
}

const VALID_ENTITY_TYPES: EntityType[] = ['item', 'box', 'transport'];

const PanelContext = createContext<PanelContextValue | undefined>(undefined);

function paramsToState(params: URLSearchParams): PanelState {
  const rawType = params.get('entity');
  const entityType = VALID_ENTITY_TYPES.includes(rawType as EntityType)
    ? (rawType as EntityType)
    : null;
  const multiRaw = params.get('multi');
  const multiSelection = multiRaw ? multiRaw.split(',').filter(Boolean) : null;
  return {
    entityType,
    // multiSelection and entityId are mutually exclusive per spec
    entityId: multiSelection?.length ? null : (params.get('id') ?? null),
    activeTab: params.get('tab') ?? null,
    multiSelection: multiSelection?.length ? multiSelection : null,
    // loadRevision is not URL-synced; it resets to 0 on page load (fresh mount always reloads)
    loadRevision: 0,
  };
}

function stateToParams(state: PanelState): Record<string, string> {
  const params: Record<string, string> = {};
  if (state.entityType) params['entity'] = state.entityType;
  if (state.entityId) params['id'] = state.entityId;
  if (state.activeTab) params['tab'] = state.activeTab;
  if (state.multiSelection?.length) params['multi'] = state.multiSelection.join(',');
  return params;
}

export function PanelProvider({ children }: PropsWithChildren<{}>) {
  const [searchParams, setSearchParams] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();
  const [state, setState] = useState<PanelState>(() => paramsToState(searchParams));
  // On desktop start with the right panel visible; on mobile start with the list.
  const [mobileShowDetail, setMobileShowDetail] = useState(() => window.matchMedia('(min-width: 901px)').matches);
  const [panelDetailLabel, setPanelDetailLabel] = useState<string | null>(null);
  // skip the initial URL write — state was already derived from the URL on mount
  const isMounted = useRef(false);
  // Keep a ref of state for setMainView so it doesn't need state in its dep array.
  const stateRef = useRef(state);
  stateRef.current = state;

  const mainView = useMemo(() => pathToMainView(location.pathname), [location.pathname]);

  // Preserve panel search params when switching main views so the right column stays stable.
  // extraParams are merged after panel params so callers can inject filter params (e.g. box=B-xxx).
  const setMainView = useCallback((view: MainView, extraParams?: Record<string, string>) => {
    const panelParams = stateToParams(stateRef.current);
    const allParams = extraParams ? { ...panelParams, ...extraParams } : panelParams;
    const qs = new URLSearchParams(allParams).toString();
    navigate(qs ? `${MAIN_VIEW_PATHS[view]}?${qs}` : MAIN_VIEW_PATHS[view]);
  }, [navigate]);

  useEffect(() => {
    if (!isMounted.current) {
      isMounted.current = true;
      return;
    }
    // Merge panel params into existing search params instead of replacing all params.
    // Replacing would clobber list-page filter params like ?box= causing spurious refetches.
    setSearchParams((prev) => {
      const next = new URLSearchParams(prev);
      next.delete('entity');
      next.delete('id');
      next.delete('tab');
      next.delete('multi');
      for (const [k, v] of Object.entries(stateToParams(state))) {
        next.set(k, v);
      }
      return next;
    }, { replace: true });
  }, [state, setSearchParams]);

  // Preserve activeTab when navigating within the same entity type (X-Y navigation).
  // Always increment loadRevision so ItemDetail remounts and fetches fresh data on every selection.
  const setEntity = useCallback((type: EntityType, id: string) => {
    setState(prev => ({
      entityType: type,
      entityId: id,
      activeTab: prev.entityType === type ? prev.activeTab : (DEFAULT_TAB[type] ?? 'reference'),
      multiSelection: null,
      loadRevision: prev.loadRevision + 1,
    }));
    setMobileShowDetail(true);
  }, []);

  const setCreateMode = useCallback((type: EntityType) => {
    setState((prev) => ({
      ...prev,
      entityType: type,
      entityId: null,
      activeTab: 'create',
      multiSelection: null,
      loadRevision: prev.loadRevision + 1,
    }));
    setMobileShowDetail(true);
  }, []);

  const setTab = useCallback((tab: string | null) => {
    setState((prev) => ({ ...prev, activeTab: tab }));
  }, []);

  const setMultiSelection = useCallback((ids: string[]) => {
    setState((prev) => ({
      ...prev,
      entityId: null,
      multiSelection: ids.length > 0 ? ids : null
    }));
    if (ids.length > 0) setMobileShowDetail(true);
  }, []);

  const clearSelection = useCallback(() => {
    setState((prev) => ({
      ...prev,
      entityType: null,
      entityId: null,
      activeTab: null,
      multiSelection: null,
    }));
    setMobileShowDetail(false);
  }, []);

  // Clears only multi-selection without touching single-entity state.
  // Use this instead of clearSelection() when bulk checkbox ops end — preserves the detail panel.
  const clearMultiSelection = useCallback(() => {
    setState((prev) => ({ ...prev, multiSelection: null }));
  }, []);

  const value = useMemo<PanelContextValue>(
    () => ({ ...state, setEntity, setCreateMode, setTab, setMultiSelection, clearSelection, clearMultiSelection, mainView, setMainView, mobileShowDetail, setMobileShowDetail, panelDetailLabel, setPanelDetailLabel }),
    [state, setEntity, setCreateMode, setTab, setMultiSelection, clearSelection, clearMultiSelection, mainView, setMainView, mobileShowDetail, panelDetailLabel]
  );

  return <PanelContext.Provider value={value}>{children}</PanelContext.Provider>;
}

export function usePanelContext(): PanelContextValue {
  const context = useContext(PanelContext);
  if (!context) {
    throw new Error('usePanelContext must be used within a PanelProvider');
  }
  return context;
}
