import React, { useCallback, useEffect, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { logError, logger } from '../utils/logger';

type BarcodeDetectionResult = { rawValue?: string; format?: string };

interface BarcodeDetectorInstance {
  detect: (source: CanvasImageSource) => Promise<BarcodeDetectionResult[]>;
}

type BarcodeDetectorCtor = new (options?: { formats?: string[] }) => BarcodeDetectorInstance;

type BoxQrPayload = {
  id: string;
  [key: string]: unknown;
};

type ScanStatus = 'idle' | 'scanning' | 'success' | 'error';

type QrTarget = {
  id: string;
  label: string;
  path: string;
};

type QrCallback = 'NavigateToEntity';
type QrScanIntent = 'add-item' | 'relocate-box' | 'shelf-add-box' | 'placement-scan' | 'search';

const delay = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

type ScanLogInfo = { inventoryPending?: boolean; lastInventoryDate?: string | null; itemCount?: number };
type DuePrompt = { target: QrTarget; lastInventoryDate: string | null; itemCount: number };

// "Später" silences the due prompt for that box on this device until the day ends, so a box
// that is opened many times a day doesn't nag on every scan.
const deferKey = (boxId: string) => `inventory:deferred:${boxId}`;
const todayStamp = () => new Date().toISOString().slice(0, 10);

function isDeferredToday(boxId: string): boolean {
  try {
    return localStorage.getItem(deferKey(boxId)) === todayStamp();
  } catch {
    return false;
  }
}

function deferToday(boxId: string): void {
  try {
    localStorage.setItem(deferKey(boxId), todayStamp());
  } catch {
    /* storage unavailable → the prompt simply shows again next time */
  }
}

function triggerSuccessFeedback() {
  try { navigator.vibrate?.([200]); } catch { /* vibration unsupported */ }
  try {
    const ctx = new AudioContext();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.frequency.value = 880;
    gain.gain.setValueAtTime(0.3, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.4);
    osc.start();
    osc.stop(ctx.currentTime + 0.4);
  } catch { /* AudioContext unsupported */ }
}

function triggerMismatchFeedback() {
  try { navigator.vibrate?.([50]); } catch { /* vibration unsupported */ }
  try {
    const ctx = new AudioContext();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.frequency.value = 300;
    gain.gain.setValueAtTime(0.15, ctx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, ctx.currentTime + 0.15);
    osc.start();
    osc.stop(ctx.currentTime + 0.15);
  } catch { /* AudioContext unsupported */ }
}

export default function QrScannerPage() {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const detectorRef = useRef<BarcodeDetectorInstance | null>(null);
  const detectionTimerRef = useRef<number | null>(null);
  const [status, setStatus] = useState<ScanStatus>('idle');
  const [message, setMessage] = useState('Kamera wird vorbereitet…');
  const [payload, setPayload] = useState<BoxQrPayload | null>(null);
  const [target, setTarget] = useState<QrTarget | null>(null);
  const [rawContent, setRawContent] = useState('');
  const [showRawDetails, setShowRawDetails] = useState(false);
  const [logErrorMessage, setLogErrorMessage] = useState<string | null>(null);
  const [mismatchToast, setMismatchToast] = useState(false);
  // Full-frame visual confirmation on scan (green ✓ / red ✗) to back up the audio + haptic cues.
  const [flash, setFlash] = useState<null | 'success' | 'error'>(null);
  const flashTimerRef = useRef<number | null>(null);
  // Blocks the detection interval for 1.5 s after a mismatch so the same wrong code isn't re-triggered while still in frame.
  const skipDetectionRef = useRef(false);
  // Fallback when a label is damaged or the camera can't read it: type a code or an Artikelnummer.
  const [manualValue, setManualValue] = useState('');
  const [manualError, setManualError] = useState<string | null>(null);
  const [duePrompt, setDuePrompt] = useState<DuePrompt | null>(null);
  const navigate = useNavigate();

  const showFlash = useCallback((kind: 'success' | 'error') => {
    setFlash(kind);
    if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current);
    flashTimerRef.current = window.setTimeout(() => setFlash(null), 600);
  }, []);

  const signalSuccess = useCallback(() => {
    triggerSuccessFeedback();
    showFlash('success');
  }, [showFlash]);

  const signalMismatch = useCallback(() => {
    triggerMismatchFeedback();
    showFlash('error');
  }, [showFlash]);

  useEffect(() => () => {
    if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current);
  }, []);
  const location = useLocation();
  const returnTo = (() => {
    try {
      const stateReturnTo = (location.state as { returnTo?: unknown } | null)?.returnTo;
      const queryReturnTo = new URLSearchParams(location.search).get('returnTo');
      const rawReturnTo = typeof stateReturnTo === 'string' ? stateReturnTo : queryReturnTo;
      if (!rawReturnTo) {
        return '';
      }
      const trimmed = rawReturnTo.trim();
      if (!trimmed) {
        return '';
      }
      if (!trimmed.startsWith('/')) {
        logger.warn?.('Ignoring invalid QR returnTo value', { returnTo: trimmed });
        return '';
      }
      return trimmed;
    } catch (error) {
      logError('Failed to parse QR returnTo value', error);
      return '';
    }
  })();
  // TODO(qr-callback): Add callback schema validation in a shared QR navigation helper if more callback types are introduced.
  // TODO(qr-intent): Move QR intent parsing into shared helper once more scan flows are introduced.
  const callback = (() => {
    try {
      const stateCallback = (location.state as { callback?: unknown } | null)?.callback;
      const queryCallback = new URLSearchParams(location.search).get('callback');
      const rawCallback = typeof stateCallback === 'string' ? stateCallback : queryCallback;
      if (!rawCallback) {
        return null;
      }
      const trimmed = rawCallback.trim();
      if (!trimmed) {
        return null;
      }
      if (trimmed === 'NavigateToEntity') {
        return trimmed as QrCallback;
      }
      logger.warn?.('Ignoring invalid QR callback value', { callback: trimmed });
      return null;
    } catch (error) {
      logError('Failed to parse QR callback value', error);
      return null;
    }
  })();


  const intent = (() => {
    try {
      const stateIntent = (location.state as { intent?: unknown } | null)?.intent;
      const queryIntent = new URLSearchParams(location.search).get('intent');
      const rawIntent = typeof stateIntent === 'string' ? stateIntent : queryIntent;
      if (!rawIntent) {
        return null;
      }
      const trimmed = rawIntent.trim();
      if (!trimmed) {
        return null;
      }
      if (trimmed === 'add-item' || trimmed === 'relocate-box' || trimmed === 'shelf-add-box' || trimmed === 'placement-scan' || trimmed === 'search') {
        return trimmed as QrScanIntent;
      }
      logger.warn?.('Ignoring invalid QR intent value', { intent: trimmed });
      return null;
    } catch (error) {
      logError('Failed to parse QR intent value', error);
      return null;
    }
  })();

  const searchTarget = (() => {
    try {
      const stateVal = (location.state as { searchTarget?: unknown } | null)?.searchTarget;
      const queryVal = new URLSearchParams(location.search).get('searchTarget');
      const raw = typeof stateVal === 'string' ? stateVal : queryVal;
      return raw?.trim() || null;
    } catch { return null; }
  })();

  const searchLabel = (() => {
    try {
      const stateVal = (location.state as { searchLabel?: unknown } | null)?.searchLabel;
      const queryVal = new URLSearchParams(location.search).get('searchLabel');
      const raw = typeof stateVal === 'string' ? stateVal : queryVal;
      return raw?.trim() || null;
    } catch { return null; }
  })();

  // TODO(qr-scan-routing): Revisit S- routing if a dedicated shelf detail route is added.
  // TODO(qr-scan-routing): Confirm itemUUID return payloads are still needed after QR schema consolidation.
  const stopCamera = useCallback(() => {
    if (detectionTimerRef.current !== null) {
      window.clearInterval(detectionTimerRef.current);
      detectionTimerRef.current = null;
    }
    detectorRef.current = null;
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((track) => {
        try {
          track.stop();
        } catch (err) {
          logError('Failed to stop media track', err);
        }
      });
      streamRef.current = null;
    }
    if (videoRef.current) {
      videoRef.current.pause();
      videoRef.current.srcObject = null;
    }
  }, []);

  useEffect(() => () => { stopCamera(); }, [stopCamera]);

  const logScan = useCallback(async (qrPayload: BoxQrPayload): Promise<ScanLogInfo | null> => {
    try {
      const res = await fetch('/api/qr-scan/log', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          payload: qrPayload,
          scannedAt: new Date().toISOString()
        })
      });
      if (!res.ok) {
        const text = await res.text().catch(() => '');
        throw new Error(text || `HTTP ${res.status}`);
      }
      setLogErrorMessage(null);
      return await res.json().catch(() => null) as ScanLogInfo | null;
    } catch (err) {
      logError('Failed to log QR scan', err);
      setLogErrorMessage('Scan konnte nicht protokolliert werden. Bitte später erneut versuchen.');
      return null;
    }
  }, []);

  const resolveTarget = useCallback((qrId: string): QrTarget => {
    const prefix = qrId.slice(0, 2).toUpperCase();
    if (prefix === 'I-') {
      return { id: qrId, label: 'Artikel', path: `/items/${encodeURIComponent(qrId)}` };
    }
    if (prefix === 'B-' || prefix === 'S-' || prefix === 'U-') {
      return { id: qrId, label: 'Behälter', path: `/boxes/${encodeURIComponent(qrId)}` };
    }
    throw new Error(`Unbekannter QR-Code-Typ: ${qrId}`);
  }, []);

  const navigateToTarget = useCallback((nextTarget: QrTarget) => {
    try {
      navigate(nextTarget.path);
    } catch (err) {
      logError('Navigation after QR scan failed', err, { qrId: nextTarget.id, path: nextTarget.path });
      setMessage('Navigation fehlgeschlagen. Bitte Seite manuell öffnen.');
    }
  }, [navigate]);

  // Opening a box by scan: if it's due for inventory, ask first (plan Flow A) instead of navigating.
  const openScannedEntity = useCallback(async (nextTarget: QrTarget, info: ScanLogInfo | null) => {
    const isBox = /^[BS]-/i.test(nextTarget.id);
    if (isBox && info?.inventoryPending && !isDeferredToday(nextTarget.id)) {
      logger.info?.('Inventory due prompt shown', { boxId: nextTarget.id });
      setDuePrompt({
        target: nextTarget,
        lastInventoryDate: info.lastInventoryDate ?? null,
        itemCount: typeof info.itemCount === 'number' ? info.itemCount : 0,
      });
      setMessage('Inventur fällig');
      return;
    }
    await delay(280);
    navigateToTarget(nextTarget);
  }, [navigateToTarget]);

  const navigateToReturn = useCallback((path: string, payloadData: { id: string; rawPayload: string; intent?: QrScanIntent }) => {
    try {
      navigate(path, { state: { qrReturn: payloadData } });
    } catch (err) {
      logError('Return navigation after QR scan failed', err, { qrId: payloadData.id, path });
      setMessage('Navigation fehlgeschlagen. Bitte Seite manuell öffnen.');
    }
  }, [navigate]);

  const handleDecoded = useCallback(async (raw: string) => {
    if (skipDetectionRef.current) return;
    setRawContent(raw);
    try {
      const data = JSON.parse(raw);
      if (!data || typeof data !== 'object') {
        throw new Error('QR-Code enthält kein gültiges JSON-Objekt.');
      }
      const id = typeof (data as { id?: unknown }).id === 'string' ? (data as { id?: string })?.id?.trim() : '';
      if (!id) {
        throw new Error('QR-Code enthält keine gültige "id".');
      }
      const normalized: BoxQrPayload = { ...(data as Record<string, unknown>), id };
      const itemUUID = typeof (data as { itemUUID?: unknown }).itemUUID === 'string'
        ? (data as { itemUUID?: string })?.itemUUID?.trim()
        : typeof (data as { ItemUUID?: unknown }).ItemUUID === 'string'
          ? (data as { ItemUUID?: string })?.ItemUUID?.trim()
          : '';
      const minimalReturnPayload = { id, rawPayload: raw, itemUUID: itemUUID || undefined, intent: intent ?? undefined };

      if (searchTarget) {
        if (id === searchTarget) {
          signalSuccess();
          setPayload(normalized);
          setStatus('success');
          stopCamera();
          setMessage('Gefunden!');
          logger.info?.('QR search match found', { id, searchTarget, returnTo });
          await logScan(normalized);
          await delay(280);
          if (returnTo) {
            navigateToReturn(returnTo, minimalReturnPayload);
          } else {
            const nextTarget = resolveTarget(id);
            setTarget(nextTarget);
            navigateToTarget(nextTarget);
          }
        } else {
          signalMismatch();
          setMismatchToast(true);
          skipDetectionRef.current = true;
          window.setTimeout(() => {
            setMismatchToast(false);
            skipDetectionRef.current = false;
          }, 1500);
        }
        return;
      }

      signalSuccess();
      setPayload(normalized);
      setStatus('success');
      stopCamera();
      if (returnTo) {
        if (callback === 'NavigateToEntity') {
          const nextTarget = resolveTarget(id);
          setTarget(nextTarget);
          setMessage(`${nextTarget.label} erkannt. Weiterleitung läuft…`);
          logger.info?.('QR scan resolved via callback navigation', { id, callback, path: nextTarget.path, returnTo, intent, prefix: id.slice(0, 2).toUpperCase() });
          await openScannedEntity(nextTarget, await logScan(normalized));
          return;
        }
        setTarget(null);
        setMessage('QR-Code erkannt. Rückkehr läuft…');
        logger.info?.('QR scan resolved for return navigation', { id, returnTo, callback, intent, prefix: id.slice(0, 2).toUpperCase() });
        await logScan(normalized);
        await delay(280);
        navigateToReturn(returnTo, minimalReturnPayload);
        return;
      }
      const nextTarget = resolveTarget(id);
      setTarget(nextTarget);
      setMessage(`${nextTarget.label} erkannt. Weiterleitung läuft…`);
      logger.info?.('QR scan resolved', { id, path: nextTarget.path, intent, prefix: id.slice(0, 2).toUpperCase() });
      await openScannedEntity(nextTarget, await logScan(normalized));
    } catch (err) {
      logError('QR payload validation failed', err);
      signalMismatch();
      stopCamera();
      setTarget(null);
      setStatus('error');
      setMessage(err instanceof Error ? err.message : 'Unbekannter Fehler beim Lesen des QR-Codes.');
    }
  }, [callback, intent, logScan, navigateToReturn, navigateToTarget, openScannedEntity, resolveTarget, returnTo, searchTarget, signalSuccess, signalMismatch, stopCamera]);

  const startScanner = useCallback(async () => {
    stopCamera();
    setPayload(null);
    setTarget(null);
    setRawContent('');
    setLogErrorMessage(null);
    setShowRawDetails(false);
    setStatus('scanning');
    setMessage('Kamera wird initialisiert… Bitte Zugriff erlauben.');

    try {
      if (typeof window === 'undefined') {
        throw new Error('Scanner kann nur im Browser verwendet werden.');
      }
      if (!navigator.mediaDevices?.getUserMedia) {
        throw new Error('Kamerazugriff wird von diesem Gerät nicht unterstützt.');
      }

      const ctor = (window as typeof window & { BarcodeDetector?: BarcodeDetectorCtor }).BarcodeDetector;
      if (!ctor) {
        throw new Error('Dieser Browser unterstützt kein Live-Scanning (BarcodeDetector fehlt).');
      }

      detectorRef.current = new ctor({ formats: ['qr_code'] });
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: 'environment' } },
        audio: false
      });
      streamRef.current = stream;

      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        videoRef.current.muted = true;
        videoRef.current.playsInline = true;
        try {
          await videoRef.current.play();
        } catch (err) {
          logError('Failed to start video playback', err);
        }
      }

      setMessage(searchTarget ? `Scanne QR-Codes — suche: ${searchLabel ?? searchTarget}` : 'Halte den QR-Code vor die Kamera.');

      detectionTimerRef.current = window.setInterval(async () => {
        if (!detectorRef.current || !videoRef.current) {
          return;
        }
        try {
          const detections = await detectorRef.current.detect(videoRef.current);
          if (!detections.length) {
            return;
          }
          const first = detections.find((d) => d.format === 'qr_code') || detections[0];
          if (first.rawValue) {
            await handleDecoded(first.rawValue);
          }
        } catch (err) {
          logError('QR detection error', err);
          stopCamera();
          setStatus('error');
          setMessage('Fehler beim Lesen des QR-Codes. Bitte erneut versuchen.');
        }
      }, 400);
    } catch (err) {
      logError('QR scanner initialisation failed', err);
      stopCamera();
      setStatus('error');
      setMessage(err instanceof Error ? err.message : 'Kamera konnte nicht gestartet werden.');
    }
  }, [handleDecoded, searchLabel, searchTarget, stopCamera]);

  useEffect(() => {
    void startScanner();
    return () => {
      stopCamera();
    };
  }, [startScanner, stopCamera]);

  const handleRetry = useCallback(() => {
    void startScanner();
  }, [startScanner]);

  // Explicit exit so the user never has to rely on browser-back to leave the camera.
  // In the placement loop, signal the placement view to finish (→ inventory reconciliation)
  // instead of bouncing straight back into the scanner.
  const handleClose = useCallback(() => {
    stopCamera();
    if (intent === 'placement-scan' && returnTo) {
      navigate(returnTo, { state: { qrReturn: { intent: 'placement-scan', finish: true } } });
      return;
    }
    navigate(-1);
  }, [intent, returnTo, navigate, stopCamera]);

  const handleManualSubmit = useCallback(async (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const value = manualValue.trim();
    if (!value) return;
    setManualError(null);
    // Typed QR ids go through the exact same path as a camera scan (logging, search match, return).
    if (/^[IBS]-/i.test(value)) {
      skipDetectionRef.current = false;
      setManualValue('');
      await handleDecoded(JSON.stringify({ id: value }));
      return;
    }
    // Anything else is an Artikelnummer. Only the item placement loop can resolve one to an instance;
    // flows that expect a box/shelf would misread it, so they get a clear hint instead.
    if (searchTarget || (returnTo && intent !== 'placement-scan')) {
      setManualError('Hier bitte den Code eingeben (beginnt mit B-, S- oder I-).');
      return;
    }
    stopCamera();
    setManualValue('');
    logger.info?.('Manual Artikelnummer entry', { artikelNummer: value, returnTo, intent });
    if (returnTo) {
      // nonce: typing the same Artikelnummer twice (two instances in the box) must not be deduped
      navigate(returnTo, {
        state: { qrReturn: { id: value, artikelNummer: value, rawPayload: '', intent, nonce: Date.now() } }
      });
      return;
    }
    navigateToTarget({ id: value, label: 'Artikel', path: `/items/${encodeURIComponent(value)}` });
  }, [handleDecoded, intent, manualValue, navigate, navigateToTarget, returnTo, searchTarget, stopCamera]);

  const notice = (() => {
    const raw = (location.state as { notice?: unknown } | null)?.notice;
    return typeof raw === 'string' && raw.trim() ? raw.trim() : null;
  })();

  const handleNavigate = useCallback(() => {
    if (!target) {
      return;
    }
    navigateToTarget(target);
  }, [navigateToTarget, target]);

  const handleRawToggle = useCallback((event: React.SyntheticEvent<HTMLDetailsElement>) => {
    setShowRawDetails(event.currentTarget.open);
  }, []);

  const additionalFieldCount = payload ? Object.keys(payload).filter((key) => key !== 'id').length : 0;

  return (
    <div className="container qr-scanner">
      <div className="qr-scanner__toolbar">
        <h1>QR-Scanner</h1>
        <button type="button" className="btn btn--ghost qr-scanner__close" onClick={handleClose}>
          ✕ Schliessen
        </button>
      </div>
      <div className="card">
        {searchTarget && (
          <p className="search-target-hint">
            Suche: <strong>{searchLabel ?? searchTarget}</strong>
          </p>
        )}
        <div className={`video-frame${flash ? ` video-frame--${flash}` : ''}`}>
          <video ref={videoRef} className="qr-video" autoPlay playsInline muted />
          {flash && (
            <div className={`qr-flash qr-flash--${flash}`} aria-hidden="true">
              <span className="qr-flash__icon">{flash === 'success' ? '✓' : '✕'}</span>
            </div>
          )}
        </div>
        {notice && <p className="status success qr-scanner__notice">{notice}</p>}
        <p className={`status ${status}`}>{message}</p>
        {!duePrompt && (
        <form className="qr-scanner__manual" onSubmit={(e) => void handleManualSubmit(e)}>
          <label htmlFor="qr-manual-input">Code lässt sich nicht scannen?</label>
          <div className="qr-scanner__manual-row">
            <input
              id="qr-manual-input"
              type="text"
              inputMode="text"
              autoComplete="off"
              placeholder={intent === 'placement-scan' || !returnTo ? 'Artikelnummer oder Code' : 'Code (B-, S-, I-)'}
              value={manualValue}
              onChange={(e) => { setManualValue(e.target.value); setManualError(null); }}
            />
            <button type="submit" className="btn" disabled={!manualValue.trim()}>Übernehmen</button>
          </div>
          {manualError && <p className="error">{manualError}</p>}
        </form>
        )}
        {mismatchToast && (
          <p className="status scanning search-mismatch">Nicht dieser — weiter scannen</p>
        )}
        {logErrorMessage && <p className="error">{logErrorMessage}</p>}
        {duePrompt && (
          <div className="qr-scanner__due" role="alertdialog" aria-labelledby="qr-due-title">
            <h2 id="qr-due-title">Inventur fällig: {duePrompt.target.id}</h2>
            <p>
              {duePrompt.lastInventoryDate
                ? `Zuletzt geprüft am ${new Date(duePrompt.lastInventoryDate).toLocaleDateString('de-CH')}.`
                : 'Noch nie geprüft.'}{' '}
              {duePrompt.itemCount} Artikel erfasst.
            </p>
            <div className="actions">
              <button
                type="button"
                className="btn btn--primary"
                onClick={() => navigate(`/placement/${encodeURIComponent(duePrompt.target.id)}?mode=items`)}
              >
                Jetzt prüfen
              </button>
              <button
                type="button"
                className="btn"
                onClick={() => {
                  deferToday(duePrompt.target.id);
                  navigateToTarget(duePrompt.target);
                }}
              >
                Später
              </button>
            </div>
          </div>
        )}
        {duePrompt ? null : payload ? (
          <div className="result">
            <h2>{target?.label ?? 'Scan'} {payload.id}</h2>
            <p className="result-meta">
              {additionalFieldCount > 0
                ? `Der QR-Code enthält ${additionalFieldCount} weitere ${additionalFieldCount === 1 ? 'Feld' : 'Felder'}.`
                : 'Der QR-Code enthält keine weiteren Felder.'}
            </p>
            <div className="actions">
              {target && <button type="button" onClick={handleNavigate}>{target.label} öffnen</button>}
              <button type="button" onClick={handleRetry}>Nochmal scannen</button>
            </div>
          </div>
        ) : (
          <div className="actions">
            <button type="button" onClick={handleRetry}>
              {status === 'scanning' ? 'Scanner neu starten' : 'Erneut versuchen'}
            </button>
          </div>
        )}
        {(rawContent || payload) && (
          <details className="raw" onToggle={handleRawToggle}>
            <summary>Rohdaten anzeigen</summary>
            {showRawDetails && (
              <>
                {payload && <pre>{JSON.stringify(payload, null, 2)}</pre>}
                {rawContent && <pre>{rawContent}</pre>}
              </>
            )}
          </details>
        )}
      </div>
    </div>
  );
}
