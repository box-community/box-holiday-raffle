'use client';

import { Mark } from './mark';
import Script from 'next/script';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';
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
  const running = useRef(false);
  const queue = useRef<File[]>([]);
  const savedFileId = useRef<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [ready, setReady] = useState(false);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<{ index: number; total: number; filename: string } | null>(null);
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
    savedFileId.current = null;
  }

  async function cancelUpload() {
    setBusy(true);
    setError('');
    try {
      await discardPhoto();
      queue.current = [];
      setProgress(null);
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Could not close the uploader.');
    } finally {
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
    return new Promise<string>((resolve, reject) => {
      widget.addListener('upload', data => {
        const photo = uploadedFile(data);
        if (photo) resolve(photo.id);
        else reject(new Error('Could not read the uploaded photo. Please retry.'));
      });
      widget.addListener('error', data => reject(new Error(uploadErrorMessage(data))));
      widget.show(folderId, token, {
        container: '#box-photo-uploader',
        fileLimit: 1,
        files: [selected],
        isPrepopulateFilesEnabled: true,
        overwrite: false,
        onClose: null,
      });
    });
  }

  async function uploadBatch(selected?: File[]) {
    if (running.current || !name.trim()) return;
    if (selected) {
      if (!selected.length) return;
      const invalid = selected.find(file => !/\.(jpe?g|png|webp|gif)$/i.test(file.name));
      if (invalid) {
        setError(`Choose JPG, PNG, WebP, or GIF photos. ${invalid.name} is unsupported.`);
        return;
      }
      queue.current = selected;
    }
    const total = selected?.length ?? progress?.total ?? queue.current.length;
    running.current = true;
    setBusy(true);
    setError('');
    try {
      while (queue.current.length && nameInput.current?.isConnected) {
        const current = queue.current[0];
        setProgress({ index: total - queue.current.length + 1, total, filename: current.name });

        // Each photo owns a temporary folder. Finalizing one cannot delete another.
        if (!savedFileId.current) {
          if (uploadSession.current) await discardPhoto();
          const id = await openUploader(current);
          if (!id) return;
          savedFileId.current = id;
        }
        finalizing.current = true;
        const response = await fetch('/api/photos', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ...uploadSession.current, fileId: savedFileId.current, name: name.trim() }),
        });
        if (!response.ok) {
          const data = await response.json();
          throw new Error(data.error || 'Could not save this entry.');
        }
        uploadSession.current = null;
        savedFileId.current = null;
        finalizing.current = false;
        queue.current.shift();
        closeUploader();
      }
      if (!queue.current.length && nameInput.current?.isConnected) router.push('/thanks');
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'Please try again.';
      setError(`Could not finish ${queue.current[0]?.name ?? 'this photo'}. ${reason}`);
    } finally {
      finalizing.current = false;
      running.current = false;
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
      <header className="top"><span className="spark"><Mark /></span></header>
      <section className="hero">
        <p className="eyebrow">Christmas Eve Eve Party</p>
        <h1>Holiday<br /><em>Photo Raffle</em></h1>
        <p className="intro">Share a moment from the season.<br />You might be the next lucky pick.</p>
        <div className="ornaments" aria-hidden="true"><span><Mark /></span><span><Mark kind="sparkle" /></span><span><Mark /></span></div>
      </section>
      <section className="form-card">
        <h2>Enter the raffle</h2>
        <p className="muted">Choose one or more photos. Each photo is a raffle entry. JPG, PNG, WebP and GIF are supported.</p>
        <form onSubmit={event => event.preventDefault()}>
          <label htmlFor="name">Your full name</label>
          <input
            ref={nameInput}
            id="name"
            value={name}
            onChange={event => setName(event.target.value)}
            readOnly={busy || !!progress}
            autoComplete="name"
            maxLength={100}
            required
          />
          <input
            ref={picker}
            type="file"
            multiple
            hidden
            accept="image/*"
            onChange={event => {
              const selected = Array.from(event.target.files ?? []);
              event.target.value = '';
              void uploadBatch(selected);
            }}
          />
          <button className="submit" type="button" disabled={!name.trim() || !ready || busy}
            onClick={() => progress ? void uploadBatch() : picker.current?.click()}>
            {busy ? 'Saving photos…' : progress ? 'Retry remaining photos' : 'Upload Photos'}
          </button>
          {progress && (
            <p className="uploaded-photo" role="status">
              Photo {progress.index} of {progress.total}: {progress.filename}
            </p>
          )}
        </form>
        <div id="box-photo-uploader" hidden />
        {progress && !busy && error && (
          <button type="button" className="upload-reset" onClick={cancelUpload}>
            Discard remaining photos
          </button>
        )}
        {error && <p className="error" role="alert">{error}</p>}
        <p className="privacy">Your photo will be part of the holiday fun.</p>
      </section>
      <footer><span>MADE FOR MERRY MOMENTS</span><span><Mark /></span></footer>
    </main>
  );
}
