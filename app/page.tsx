'use client';

import Script from 'next/script';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import type { UploadSession } from '@/lib/box';

const uploaderAssets = 'https://cdn01.boxcdn.net/platform/elements/23.0.0/en-US';

type BoxUploader = {
  show(folderId: string, token: string, options: {
    container: string;
    fileLimit: number;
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

  if (status === 401) return `The upload session expired. Close and reopen the uploader${suffix}.`;
  if (status === 403 || status === 404) return `Box could not grant access to the raffle folder${suffix}.`;
  if (status === 409) return `A file with that name already exists. Rename your photo and try again${suffix}.`;
  if (status === 413 || code === 'file_size_limit_exceeded') return `This photo exceeds Box’s upload limit. Choose a smaller photo${suffix}.`;
  if (!status) return `The browser didn’t receive an upload response${suffix}. Try again or let the organizer know.`;
  return `Box couldn’t upload your photo${suffix}. Please try again.`;
}

export default function Home() {
  const router = useRouter();
  const uploader = useRef<BoxUploader | null>(null);
  const finalizing = useRef(false);
  const uploadSession = useRef<UploadSession | null>(null);
  const [ready, setReady] = useState(false);
  const [name, setName] = useState('');
  const [file, setFile] = useState<ReturnType<typeof uploadedFile>>(null);
  const [busy, setBusy] = useState(false);
  const [open, setOpen] = useState(false);
  const [error, setError] = useState('');

  useEffect(() => () => {
    uploader.current?.removeAllListeners();
    uploader.current?.hide();
  }, []);

  function closeUploader() {
    uploader.current?.removeAllListeners();
    uploader.current?.hide();
    uploader.current = null;
    setOpen(false);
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
    finalizing.current = true;
    setBusy(true);
    setError('');
    try {
      const response = await fetch('/api/photos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...uploadSession.current, name: name.trim(), fileId: photo.id }),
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

  async function openUploader() {
    const { Box } = window as Window & { Box?: { ContentUploader: new () => BoxUploader } };
    if (!Box?.ContentUploader) throw new Error('The photo uploader is unavailable. Reload to try again.');

    const response = await fetch('/api/photos/token', { method: 'POST' });
    const { folderId, sessionId, token, error: message } = await response.json();
    if (!response.ok) throw new Error(message);
    uploadSession.current = { folderId, sessionId };

    const widget = new Box.ContentUploader();
    uploader.current = widget;
    widget.addListener('upload', data => {
      const photo = uploadedFile(data);
      if (photo) {
        setFile(photo);
        void finishEntry(photo);
      } else {
        setError('We could not read the uploaded photo. Please try again.');
      }
    });
    widget.addListener('error', data => {
      setError(uploadErrorMessage(data));
    });
    try {
      widget.show(folderId, token, {
        container: '#box-photo-uploader',
        fileLimit: 1,
        onClose: null,
      });
    } catch (error) {
      await discardPhoto();
      throw error;
    }
    setOpen(true);
  }

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError('');
    if (!name.trim()) {
      setError('Please enter your full name.');
      return;
    }

    setBusy(true);
    try {
      if (!file) {
        if (uploadSession.current) await discardPhoto();
        await openUploader();
        return;
      }
      await finishEntry(file);
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not start your entry.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="shell">
      <Script
        src={`${uploaderAssets}/uploader.js`}
        onReady={() => setReady(true)}
        onError={() => setError('Could not load the photo uploader. Reload to try again.')}
      />
      <header className="top"><span className="spark">✳</span></header>
      <section className="hero">
        <p className="eyebrow">A LITTLE HOLIDAY MAGIC</p>
        <h1>Holiday<br /><em>Photo Raffle</em></h1>
        <p className="intro">Share a moment from the season.<br />You might be the next lucky pick.</p>
        <div className="ornaments" aria-hidden="true"><span>✳</span><span>❋</span><span>✳</span></div>
      </section>
      <section className="form-card">
        <h2>Enter the raffle</h2>
        <p className="muted">Add your name and a favorite photo. JPG, PNG, WebP and GIF are supported.</p>
        <form onSubmit={submit}>
          <label htmlFor="name">Your full name</label>
          <input
            id="name"
            value={name}
            onChange={event => setName(event.target.value)}
            readOnly={busy || open}
            autoComplete="name"
            maxLength={100}
            required
          />
          {file && <p className="uploaded-photo" role="status">Uploaded: {file.name}</p>}
          {(!open || file) && (
            <button className="submit" disabled={busy || (!file && !ready)}>
              {file ? (busy ? 'Saving your entry…' : 'Retry saving entry') : 'Open photo uploader'}
              <span aria-hidden="true">↗</span>
            </button>
          )}
        </form>
        <div
          id="box-photo-uploader"
          className="box-photo-uploader"
          hidden={!!file}
        />
        {open && (
          <button type="button" className="upload-reset" onClick={cancelUpload} disabled={busy}>
            {file ? 'Remove photo' : 'Close uploader'}
          </button>
        )}
        {error && <p className="error" role="alert">{error}</p>}
        <p className="privacy">Your photo will be part of the holiday fun.</p>
      </section>
      <footer><span>MADE FOR MERRY MOMENTS</span><span>✳</span></footer>
    </main>
  );
}
