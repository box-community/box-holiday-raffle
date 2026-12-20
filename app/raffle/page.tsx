'use client';

import Link from 'next/link';
import { useEffect, useRef, useState } from 'react';
import type { Entry } from '@/lib/box';
import { Mark } from '../mark';

export default function Raffle() {
  const [entries, setEntries] = useState<Entry[]>([]);
  const [revision, setRevision] = useState(0);
  const [loading, setLoading] = useState(true);
  const [drawing, setDrawing] = useState(false);
  const [active, setActive] = useState<number | null>(null);
  const [winner, setWinner] = useState<Entry | null>(null);
  const [error, setError] = useState('');
  const timer = useRef<number>();
  const gallery = useRef<HTMLUListElement>(null);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      setLoading(true);
      setError('');
      try {
        const response = await fetch('/api/raffle', { cache: 'no-store', signal: controller.signal });
        if (!response.ok) throw new Error();
        const data = await response.json();
        if (!controller.signal.aborted) setEntries(data.entries);
      } catch {
        if (!controller.signal.aborted) setError('Could not load the photos. Please try again.');
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void load();
    return () => controller.abort();
  }, [revision]);

  useEffect(() => () => window.clearTimeout(timer.current), []);
  useEffect(() => {
    if (active === null || !gallery.current) return;
    const tile = gallery.current.children[active] as HTMLElement;
    const list = gallery.current;
    if (!tile) return;
    if (tile.offsetTop < list.scrollTop || tile.offsetTop + tile.offsetHeight > list.scrollTop + list.clientHeight) {
      list.scrollTop = tile.offsetTop - (list.clientHeight - tile.offsetHeight) / 2;
    }
  }, [active]);

  function draw() {
    if (!entries.length || drawing || loading) return;
    const count = entries.length;
    const target = Math.floor(Math.random() * count);
    const reveal = () => {
      setActive(target);
      setWinner(entries[target]);
      setDrawing(false);
    };
    if (count === 1 || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      reveal();
      return;
    }
    setWinner(null);
    setDrawing(true);
    const steps = Math.min(24, count * 2);
    function advance(step: number) {
      if (step === steps) {
        reveal();
        return;
      }
      setActive(((target - steps + step) % count + count) % count);
      timer.current = window.setTimeout(() => advance(step + 1), 90 + 190 * (step / steps) ** 3);
    }
    advance(0);
  }

  return (
    <main className="shell">
      <header className="top"><Link href="/" className="tiny-link"><Mark kind="back" /> ADD YOUR PHOTO</Link></header>
      <section className="raffle-hero">
        <p className="eyebrow">The holiday draw</p>
        <h1>Photo <em>raffle</em></h1>
      </section>
      <section className="draw-card gallery-card" aria-label="Raffle gallery">
        <h2>{loading ? 'Loading photos…' : `${entries.length} ${entries.length === 1 ? 'photo' : 'photos'} in the raffle`}</h2>
        <button className="submit" onClick={draw} disabled={loading || !!error || drawing || !entries.length}>
          {drawing ? 'Picking a winner…' : 'Pick Winner'}
        </button>
        <div aria-live="polite" aria-atomic="true">
          {winner && <figure className="raffle-winner">
            <figcaption><span>Winner</span> {winner.name}</figcaption>
            <img src={`/api/raffle/${winner.id}?size=full`} alt={`Winning photo from ${winner.name}`} />
          </figure>}
        </div>
        {error && <p className="error" role="alert">{error}</p>}
        {!loading && !error && !entries.length && <p>No entries yet. Refresh after the first guest uploads a photo.</p>}
        {!!entries.length && <ul className="raffle-gallery" ref={gallery} aria-label="Entered photos">
          {entries.map((entry, index) => (
            <li key={entry.id} className={index === active ? 'highlighted' : ''}>
              <img src={`/api/raffle/${entry.id}`} loading={index < 4 ? 'eager' : 'lazy'} decoding="async" alt={`Photo from ${entry.name}`} />
              <span>{entry.name}</span>
            </li>
          ))}
        </ul>}
        <button className="upload-reset gallery-refresh" disabled={loading || drawing} onClick={() => {
          setActive(null);
          setWinner(null);
          setRevision(value => value + 1);
        }}>Refresh photos</button>
      </section>
    </main>
  );
}
