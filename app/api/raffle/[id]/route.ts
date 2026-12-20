import { galleryPhoto } from '@/lib/box';

export const dynamic = 'force-dynamic';

export async function GET(request: Request, { params }: { params: { id: string } }) {
  if (!/^\d{1,30}$/.test(params.id)) return new Response(null, { status: 404 });
  try {
    return await galleryPhoto(params.id, new URL(request.url).searchParams.get('size') === 'full');
  } catch (error) {
    console.error('Could not load raffle image', error);
    return new Response(null, { status: 502 });
  }
}
