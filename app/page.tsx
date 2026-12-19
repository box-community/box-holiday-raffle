'use client';

import { Mark } from './mark';
import Script from 'next/script';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { UploadSession } from '@/lib/box';

const uploaderAssets = 'https://cdn01.boxcdn.net/platform/elements/23.0.0/en-US';

type BoxUploader = {
  show(folderId: string, token: string, options: {
    container: string;
    fileLimit: number;
    files: File[];
    isPrepopulateFilesEnabled: boolean;
    overwrite: boolean;
    onClose: null;
  }): void;
  addListener(event: 'upload' | 'error', listener: (data: unknown) => void): void;
  removeAllListeners(): void;
  hide(): void;
};

function uploadedFile(data: unknown) {
  const file = Array.isArray(data) ? data[0] : data;
  if (!file || typeof file.id !== 'string' || typeof file.name !== 'string') return null;
  return { id: file.id as string, name: file.name as string };
}

function uploadErrorMessage(data: unknown) {
  const event = data as {
    error?: {
      status?: number;
      code?: unknown;
      response?: { status?: number; data?: { code?: unknown } };
    };
  } | null;
  const error = event?.error;
  const status = error?.response?.status ?? error?.status;
  const rawCode = error?.response?.data?.code ?? error?.code;
  const code = typeof rawCode === 'string' && /^[a-z0-9_]{1,64}$/i.test(rawCode) ? rawCode : '';
  const details = [status, code].filter(Boolean).join(' / ');
  const suffix = details ? ` (Box ${details})` : '';

  if (status === 401) return `The upload session expired. Select your photo again${suffix}.`;
  if (status === 403 || status === 404) return `Box could not grant access to the raffle folder${suffix}.`;
  if (status === 409) return `A file with that name already exists. Select your photo again${suffix}.`;
  if (status === 413 || code === 'file_size_limit_exceeded') return `This photo exceeds Box’s upload limit. Choose a smaller photo${suffix}.`;
  if (!status) return `The browser didn’t receive an upload response${suffix}. Try again or let the organizer know.`;
  return `Box couldn’t upload your photo${suffix}. Please try again.`;
}

export default function Home() {
  const router = useRouter();
  const uploader = useRef<BoxUploader | null>(null);
  const finalizing = useRef(false);
  const uploadSession = useRef<UploadSession | null>(null);
  const nameInput = useRef<HTMLInputElement>(null);
  const opening = useRef(false);
  const picker = useRef<HTMLInputElement>(null);
  const [ready, setReady] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [name, setName] = useState('');
  const [file, setFile] = useState<ReturnType<typeof uploadedFile>>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => {
    function releaseSession() {
      const session = uploadSession.current;
      if (!session || finalizing.current) return;
      uploadSession.current = null;
      void fetch('/api/photos', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(session),
        keepalive: true,
      }).catch(() => {});
    }
    function onPageHide(event: PageTransitionEvent) {
      if (!event.persisted) releaseSession();
    }
    window.addEventListener('pagehide', onPageHide);
    return () => {
      window.removeEventListener('pagehide', onPageHide);
      releaseSession();
      uploader.current?.removeAllListeners();
      uploader.current?.hide();
    };
  }, []);

  function closeUploader() {
    uploader.current?.removeAllListeners();
    uploader.current?.hide();
    uploader.current = null;
    setUploading(false);
  }

  async function discardPhoto() {
    if (uploadSession.current) {
      const response = await fetch('/api/photos', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(uploadSession.current),
      });
      if (!response.ok) throw new Error('Could not close the upload session. Please try again.');
      uploadSession.current = null;
    }
    closeUploader();
    setFile(null);
  }

  async function cancelUpload() {
    setBusy(true);
    setError('');
    try {
      await discardPhoto();
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not close the uploader.');
    } finally {
      setBusy(false);
    }
  }

  async function finishEntry(photo: { id: string; name: string }) {
    if (finalizing.current || !uploadSession.current) return;
    const guestName = nameInput.current?.value.trim();
    if (!guestName) {
      setError('Enter your full name to finish your entry.');
      nameInput.current?.focus();
      return;
    }
    finalizing.current = true;
    setBusy(true);
    setError('');
    try {
      const response = await fetch('/api/photos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...uploadSession.current, name: guestName, fileId: photo.id }),
      });
      const data = await response.json();
      if (!response.ok) {
        if (data.chooseAgain) await discardPhoto();
        throw new Error(data.error);
      }
      uploadSession.current = null;
      router.push('/thanks');
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Something went wrong. Please try again.');
    } finally {
      finalizing.current = false;
      setBusy(false);
    }
  }

  async function openUploader(selected: File) {
    const { Box } = window as Window & { Box?: { ContentUploader: new () => BoxUploader } };
    if (!Box?.ContentUploader) throw new Error('The photo uploader is unavailable. Reload to try again.');

    const response = await fetch('/api/photos/token', { method: 'POST' });
    const { folderId, sessionId, token, error: message } = await response.json();
    if (!response.ok) throw new Error(message);
    uploadSession.current = { folderId, sessionId };

    if (!nameInput.current?.isConnected) {
      await discardPhoto();
      return;
    }

    const widget = new Box.ContentUploader();
    uploader.current = widget;
    widget.addListener('upload', data => {
      setUploading(false);
      const photo = uploadedFile(data);
      if (photo) {
        setFile(photo);
        void finishEntry(photo);
      } else {
        setError('We could not read the uploaded photo. Please try again.');
      }
    });
    widget.addListener('error', data => {
      setUploading(false);
      setError(uploadErrorMessage(data));
    });
    try {
      widget.show(folderId, token, {
        container: '#box-photo-uploader',
        fileLimit: 1,
        files: [selected],
        isPrepopulateFilesEnabled: true,
        overwrite: false,
        onClose: null,
      });
    } catch (error) {
      await discardPhoto();
      throw error;
    }
  }

  async function uploadPhoto(selected?: File) {
    if (!selected || opening.current) return;
    if (!/\.(jpe?g|png|webp|gif)$/i.test(selected.name)) {
      setError('Choose a JPG, PNG, WebP, or GIF photo.');
      return;
    }

    opening.current = true;
    setError('');
    setUploading(true);
    try {
      if (uploadSession.current) await discardPhoto();
      setUploading(true);
      await openUploader(selected);
    } catch (error) {
      setUploading(false);
      setError(error instanceof Error ? error.message : 'Could not upload the photo.');
    } finally {
      opening.current = false;
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (file) void finishEntry(file);
  }

  return (
    <main className="shell">
      <Script
        src={`${uploaderAssets}/uploader.js`}
        onReady={() => setReady(true)}
        onError={() => setError('Could not load the photo uploader. Reload to try again.')}
      />
      <header className="top"><span className="spark"><Mark /></span></header>
      <section className="hero">
        <p className="eyebrow">Christmas Eve Eve Party</p>
        <h1>Holiday<br /><em>Photo Raffle</em></h1>
        <p className="intro">Share a moment from the season.<br />You might be the next lucky pick.</p>
        <div className="ornaments" aria-hidden="true"><span><Mark /></span><span><Mark kind="sparkle" /></span><span><Mark /></span></div>
      </section>
      <section className="form-card">
        <h2>Enter the raffle</h2>
        <p className="muted">Add your name and a favorite photo. JPG, PNG, WebP and GIF are supported.</p>
        <form onSubmit={submit}>
          <label htmlFor="name">Your full name</label>
          <input
            ref={nameInput}
            id="name"
            value={name}
            onChange={event => setName(event.target.value)}
            readOnly={busy}
            autoComplete="name"
            maxLength={100}
            required
          />
          <input
            ref={picker}
            type="file"
            hidden
            accept="image/*"
            onChange={event => {
              const selected = event.target.files?.[0];
              event.target.value = '';
              void uploadPhoto(selected);
            }}
          />
          {!file && (
            <button className="submit" type="button" disabled={!name.trim() || !ready || busy || uploading}
              onClick={() => picker.current?.click()}>
              {uploading ? 'Uploading photo…' : 'Upload Photo'}
            </button>
          )}
          {file && <p className="uploaded-photo" role="status">Uploaded: {file.name}</p>}
          {file && (
            <button className="submit" disabled={busy}>
              {busy ? 'Saving your entry…' : 'Enter the raffle'}
            </button>
          )}
        </form>
        <div id="box-photo-uploader" hidden />
        {file && (
          <button type="button" className="upload-reset" onClick={cancelUpload} disabled={busy}>
            Remove photo
          </button>
        )}
        {error && <p className="error" role="alert">{error}</p>}
        <p className="privacy">Your photo will be part of the holiday fun.</p>
      </section>
      <footer><span>MADE FOR MERRY MOMENTS</span><span><Mark /></span></footer>
    </main>
  );
}
