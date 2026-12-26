/** @jest-environment jsdom */

import React from 'react';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import PhotoCaptureModal from '../PhotoCaptureModal';

// Laptop + USB webcam: two cameras, the browser default is the built-in one.
const cameras = [
  { kind: 'videoinput', deviceId: 'builtin', label: 'Integrated Camera' },
  { kind: 'videoinput', deviceId: 'usb', label: 'Logitech USB Webcam' },
  { kind: 'audioinput', deviceId: 'mic', label: 'Mic' }
];

function fakeStream(deviceId: string) {
  const track = { stop: jest.fn(), getSettings: () => ({ deviceId }) };
  return { getTracks: () => [track], getVideoTracks: () => [track] } as unknown as MediaStream;
}

describe('PhotoCaptureModal', () => {
  let getUserMedia: jest.Mock;

  beforeEach(() => {
    window.localStorage.clear();
    getUserMedia = jest.fn((c: MediaStreamConstraints) => {
      const v = c.video as MediaTrackConstraints;
      const id = (v.deviceId as { exact?: string } | undefined)?.exact ?? 'builtin';
      return Promise.resolve(fakeStream(id));
    });
    Object.defineProperty(navigator, 'mediaDevices', {
      configurable: true,
      value: { getUserMedia, enumerateDevices: jest.fn().mockResolvedValue(cameras) }
    });
    Object.defineProperty(HTMLMediaElement.prototype, 'play', { configurable: true, value: jest.fn().mockResolvedValue(undefined) });
  });

  it('offers the cameras, switches to the chosen one and remembers it', async () => {
    const { unmount } = render(<PhotoCaptureModal isOpen onClose={jest.fn()} onCapture={jest.fn()} />);
    const select = await screen.findByRole('combobox');
    expect(screen.getAllByRole('option').map((o) => o.textContent)).toEqual(['Integrated Camera', 'Logitech USB Webcam']);
    expect((getUserMedia.mock.calls[0][0].video as MediaTrackConstraints).facingMode).toEqual({ ideal: 'environment' });

    fireEvent.change(select, { target: { value: 'usb' } });
    await waitFor(() => expect(getUserMedia).toHaveBeenLastCalledWith({ video: expect.objectContaining({ deviceId: { exact: 'usb' } }) }));
    expect(window.localStorage.getItem('mediator.cameraDeviceId')).toBe('usb');
    unmount();

    getUserMedia.mockClear();
    render(<PhotoCaptureModal isOpen onClose={jest.fn()} onCapture={jest.fn()} />);
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledWith({ video: expect.objectContaining({ deviceId: { exact: 'usb' } }) }));
  });

  it('falls back to the default camera when the remembered webcam is unplugged', async () => {
    window.localStorage.setItem('mediator.cameraDeviceId', 'gone');
    getUserMedia.mockImplementationOnce(() => Promise.reject(Object.assign(new Error('x'), { name: 'OverconstrainedError' })));
    render(<PhotoCaptureModal isOpen onClose={jest.fn()} onCapture={jest.fn()} />);
    await waitFor(() => expect(getUserMedia).toHaveBeenCalledTimes(2));
    expect((getUserMedia.mock.calls[1][0].video as MediaTrackConstraints).deviceId).toBeUndefined();
    await waitFor(() => expect((screen.getByRole('button', { name: 'Aufnehmen' }) as HTMLButtonElement).disabled).toBe(false));
  });

  it('explains that the camera needs https on plain http', async () => {
    Object.defineProperty(navigator, 'mediaDevices', { configurable: true, value: undefined });
    Object.defineProperty(window, 'isSecureContext', { configurable: true, value: false });
    render(<PhotoCaptureModal isOpen onClose={jest.fn()} onCapture={jest.fn()} />);
    expect((await screen.findByRole('alert')).textContent).toContain('https');
    Object.defineProperty(window, 'isSecureContext', { configurable: true, value: true });
  });
});
