import { NextResponse } from 'next/server';
import { galleryEntries } from '@/lib/box';

export const dynamic = 'force-dynamic';

export async function GET() {
  try {
    return NextResponse.json({ entries: await galleryEntries() }, { headers: { 'Cache-Control': 'no-store' } });
  } catch (error) {
    console.error('Could not load raffle gallery', error);
    return NextResponse.json({ error: 'Could not load the raffle photos.' }, { status: 502 });
  }
}
