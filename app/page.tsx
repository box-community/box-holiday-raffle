'use client';

import Script from 'next/script';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState, type FormEvent } from 'react';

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

export default function Home() {
  const router = useRouter();
  const uploader = useRef<BoxUploader | null>(null);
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

  async function openUploader() {
    const { Box } = window as Window & { Box?: { ContentUploader: new () => BoxUploader } };
    if (!Box?.ContentUploader) throw new Error('The photo uploader is unavailable. Reload to try again.');

    const response = await fetch('/api/photos/token', { method: 'POST' });
    const { folderId, token, error: message } = await response.json();
    if (!response.ok) throw new Error(message);

    const widget = new Box.ContentUploader();
    uploader.current = widget;
    widget.addListener('upload', data => {
      const photo = uploadedFile(data);
      if (photo) {
        setFile(photo);
        setError('');
      } else {
        setError('We could not read the uploaded photo. Please try again.');
      }
    });
    widget.addListener('error', () => {
      setError('The photo did not upload. Try again in the uploader or restart it.');
    });
    widget.show(folderId, token, {
      container: '#box-photo-uploader',
      fileLimit: 1,
      onClose: null,
    });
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
        await openUploader();
        return;
      }
      const response = await fetch('/api/photos', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name: name.trim(), fileId: file.id }),
      });
      const data = await response.json();
      if (!response.ok) {
        if (data.chooseAgain) {
          closeUploader();
          setFile(null);
        }
        throw new Error(data.error);
      }
      router.push('/thanks');
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Something went wrong. Please try again.');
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
            autoComplete="name"
            maxLength={100}
            required
          />
          {file && <p className="uploaded-photo" role="status">Uploaded: {file.name}</p>}
          {(!open || file) && (
            <button className="submit" disabled={busy || (!file && !ready)}>
              {file ? (busy ? 'Saving your entry…' : 'Enter the raffle') : 'Open photo uploader'}
              <span aria-hidden="true">↗</span>
            </button>
          )}
        </form>
        <div
          id="box-photo-uploader"
          className="box-photo-uploader"
          hidden={!!file}
        />
        {open && !file && (
          <button type="button" className="upload-reset" onClick={closeUploader}>Close uploader</button>
        )}
        {error && <p className="error" role="alert">{error}</p>}
        <p className="privacy">Your photo will be part of the holiday fun.</p>
      </section>
      <footer><span>MADE FOR MERRY MOMENTS</span><span>✳</span></footer>
    </main>
  );
}
