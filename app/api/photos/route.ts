import { NextResponse } from 'next/server';
import { registerPhoto } from '@/lib/box';

export const runtime = 'nodejs';

export async function POST(request: Request) {
  const body = await request.json().catch(() => null);
  const name = typeof body?.name === 'string' ? body.name.trim() : '';
  const fileId = body?.fileId;
  if (!name || name.length > 100) {
    return NextResponse.json({ error: 'Please enter your full name.' }, { status: 400 });
  }
  if (typeof fileId !== 'string' || !/^\d{1,30}$/.test(fileId)) {
    return NextResponse.json({ error: 'Please upload a photo first.' }, { status: 400 });
  }

  try {
    const result = await registerPhoto(fileId, name);
    if (result === 'wrong-folder') {
      return NextResponse.json({ error: 'Please upload a photo through this form.' }, { status: 400 });
    }
    if (result === 'unsupported-format') {
      return NextResponse.json(
        { error: 'Choose a JPG, PNG, WebP, or GIF for the raffle.', chooseAgain: true },
        { status: 415 },
      );
    }
    if (result === 'already-entered') {
      return NextResponse.json({ error: 'This photo has already been entered.' }, { status: 409 });
    }
    return NextResponse.json({ ok: true });
  } catch (error) {
    console.error('Could not register Box photo', error);
    return NextResponse.json(
      { error: 'Your photo uploaded, but we could not save your entry. Please try again.' },
      { status: 502 },
    );
  }
}
