import React, { useCallback, useEffect, useRef, useState } from 'react';
import { captureMediaStreamFrame } from './forms/itemFormShared';
import { logger } from '../utils/logger';

interface PhotoCaptureModalProps {
  isOpen: boolean;
  onClose: () => void;
  onCapture: (dataUrl: string) => void;
  title?: string;
  format?: 'image/png' | 'image/jpeg';
}

// A laptop with a plugged-in USB webcam has two cameras and the browser's default is usually the built-in
// one, so the choice is offered and remembered per browser.
const CAMERA_STORAGE_KEY = 'mediator.cameraDeviceId';

function readStoredCamera(): string | null {
  try {
    return window.localStorage.getItem(CAMERA_STORAGE_KEY);
  } catch {
    return null;
  }
}

function storeCamera(deviceId: string) {
  try {
    window.localStorage.setItem(CAMERA_STORAGE_KEY, deviceId);
  } catch {
    // Private mode etc.: the choice just isn't remembered.
  }
}

function videoConstraints(deviceId: string | null): MediaTrackConstraints {
  const size = { width: { ideal: 1920 }, height: { ideal: 1080 } };
  // Without a stored choice, phones should use the back camera; desktops ignore facingMode.
  return deviceId ? { ...size, deviceId: { exact: deviceId } } : { ...size, facingMode: { ideal: 'environment' } };
}

export default function PhotoCaptureModal({ isOpen, onClose, onCapture, title, format = 'image/png' }: PhotoCaptureModalProps) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const captureButtonRef = useRef<HTMLButtonElement | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [cameras, setCameras] = useState<MediaDeviceInfo[]>([]);
  const [deviceId, setDeviceId] = useState<string | null>(() => readStoredCamera());
  const [ready, setReady] = useState(false);

  const stopStream = useCallback(() => {
    if (!streamRef.current) {
      return;
    }
    try {
      streamRef.current.getTracks().forEach((track) => track.stop());
      streamRef.current = null;
    } catch (error) {
      logger.error('Failed to stop media stream tracks', { error });
    }
  }, []);

  useEffect(() => {
    if (!isOpen) {
      return () => stopStream();
    }

    let cancelled = false;
    const startStream = async () => {
      setReady(false);
      setStatusMessage(null);
      stopStream();
      if (!navigator.mediaDevices?.getUserMedia) {
        logger.warn('Camera capture requested without mediaDevices support', { secure: window.isSecureContext });
        // Browsers only offer cameras on https:// or localhost; plain http on the LAN is the common cause.
        setStatusMessage(window.isSecureContext
          ? 'Kamera nicht verfügbar.'
          : 'Kamera nur über https:// verfügbar. Bitte die Seite über https öffnen.');
        return;
      }
      let nextStream: MediaStream;
      try {
        nextStream = await navigator.mediaDevices.getUserMedia({ video: videoConstraints(deviceId) });
      } catch (error) {
        const name = (error as { name?: string })?.name;
        if (deviceId && (name === 'OverconstrainedError' || name === 'NotFoundError')) {
          // The remembered webcam is unplugged: fall back to whatever camera there is.
          logger.warn('Stored camera not available, falling back to default', { error });
          if (!cancelled) setDeviceId(null);
          return;
        }
        logger.error('Failed to start camera preview', { error });
        setStatusMessage(name === 'NotAllowedError'
          ? 'Kamerazugriff verweigert. Im Browser für diese Seite erlauben.'
          : name === 'NotFoundError'
            ? 'Keine Kamera gefunden. Webcam angeschlossen?'
            : name === 'NotReadableError'
              ? 'Kamera wird von einem anderen Programm benutzt.'
              : 'Kamera konnte nicht gestartet werden.');
        return;
      }
      if (cancelled) {
        nextStream.getTracks().forEach((track) => track.stop());
        return;
      }
      streamRef.current = nextStream;
      try {
        // Labels are only filled in after permission was granted, hence enumerating after getUserMedia.
        const devices = await navigator.mediaDevices.enumerateDevices();
        if (!cancelled) setCameras(devices.filter((d) => d.kind === 'videoinput'));
      } catch (error) {
        logger.warn('Failed to list cameras', { error });
      }
      if (videoRef.current) {
        videoRef.current.srcObject = nextStream;
        try {
          await videoRef.current.play();
        } catch (error) {
          logger.warn('Failed to autoplay camera preview', { error });
        }
      }
      if (!cancelled) setReady(true);
    };

    void startStream();

    return () => {
      cancelled = true;
      stopStream();
    };
  }, [isOpen, deviceId, stopStream]);

  useEffect(() => {
    // Enter/Space takes the picture: the person at the desk keeps one hand on the box. Focus only once the
    // button is enabled, a disabled button can't take focus.
    if (ready) captureButtonRef.current?.focus();
  }, [ready]);

  const handleClose = useCallback(() => {
    stopStream();
    onClose();
  }, [onClose, stopStream]);

  const handleCameraChange = useCallback((nextId: string) => {
    storeCamera(nextId);
    setDeviceId(nextId);
  }, []);

  const handleCapture = useCallback(() => {
    try {
      const video = videoRef.current;
      if (!video) {
        logger.warn('Photo capture attempted without video element');
        return;
      }
      const dataUrl = captureMediaStreamFrame(video, format);
      if (!dataUrl) {
        logger.warn('Photo capture returned empty data URL');
        setStatusMessage('Foto konnte nicht aufgenommen werden.');
        return;
      }
      onCapture(dataUrl);
      handleClose();
    } catch (error) {
      logger.error('Failed to capture photo from camera', { error });
      setStatusMessage('Foto konnte nicht aufgenommen werden.');
    }
  }, [format, handleClose, onCapture]);

  useEffect(() => {
    if (!isOpen) return undefined;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') handleClose(); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [isOpen, handleClose]);

  if (!isOpen) {
    return null;
  }

  const activeId = streamRef.current?.getVideoTracks()[0]?.getSettings().deviceId ?? deviceId ?? '';

  return (
    <div className="dialog-overlay photo-capture-modal__overlay" role="presentation" onClick={handleClose}>
      <div
        className="dialog-content photo-capture-modal__dialog"
        role="dialog"
        aria-modal="true"
        aria-label={title ?? 'Kamera'}
        onClick={(event) => event.stopPropagation()}
      >
        <header className="photo-capture-modal__header">
          <h2 className="dialog-title">{title ?? 'Kamera'}</h2>
          <button type="button" className="btn photo-capture-modal__close" onClick={handleClose}>
            Schliessen
          </button>
        </header>
        {cameras.length > 1 && (
          <label className="photo-capture-modal__camera">
            <span>Kamera</span>
            <select value={activeId} onChange={(e) => handleCameraChange(e.target.value)}>
              {cameras.map((cam, index) => (
                <option key={cam.deviceId || index} value={cam.deviceId}>
                  {cam.label || `Kamera ${index + 1}`}
                </option>
              ))}
            </select>
          </label>
        )}
        <div className="photo-capture-modal__body">
          <video ref={videoRef} className="photo-capture-modal__video" playsInline muted />
          {statusMessage ? <p className="photo-capture-modal__status error-text" role="alert">{statusMessage}</p> : null}
        </div>
        <footer className="photo-capture-modal__footer">
          <button ref={captureButtonRef} type="button" className="btn btn--primary" onClick={handleCapture} disabled={!ready}>
            Aufnehmen
          </button>
        </footer>
      </div>
    </div>
  );
}
