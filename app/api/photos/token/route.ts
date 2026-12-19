import { NextResponse } from 'next/server';
import { createUploadToken } from '@/lib/box';

export const runtime = 'nodejs';

export async function POST() {
  const headers = { 'Cache-Control': 'no-store' };
  try {
    return NextResponse.json(await createUploadToken(), { headers });
  } catch (error) {
    console.error('Could not prepare Box upload', error);
    return NextResponse.json(
      { error: 'Could not start the photo uploader. Please try again.' },
      { status: 502, headers },
    );
  }
}
