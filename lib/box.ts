import { randomUUID } from 'node:crypto';

const api = 'https://api.box.com/2.0';
const tokenUrl = 'https://api.box.com/oauth2/token';
let cached: { token: string; expires: number } | null = null;

async function accessToken() {
  if (cached && cached.expires > Date.now() + 60_000) return cached.token;
  const clientId = process.env.BOX_CLIENT_ID?.trim();
  const clientSecret = process.env.BOX_CLIENT_SECRET?.trim();
  const enterpriseId = process.env.BOX_ENTERPRISE_ID?.trim();
  if (!clientId || !clientSecret || !enterpriseId) {
    throw new Error('Set BOX_CLIENT_ID, BOX_CLIENT_SECRET, and BOX_ENTERPRISE_ID to connect Box.');
  }
  const form = new URLSearchParams({
    grant_type: 'client_credentials',
    client_id: clientId,
    client_secret: clientSecret,
    box_subject_type: 'enterprise',
    box_subject_id: enterpriseId,
  });
  const response = await fetch(tokenUrl, { method: 'POST', cache: 'no-store', body: form });
  const data = await response.json();
  if (!response.ok) {
    throw new Error(`Box service account authentication failed (${response.status}): ${data.error_description || 'No error details returned.'}`);
  }
  cached = {token:data.access_token,expires:Date.now()+data.expires_in*1000};
  return cached.token;
}

async function boxFetch(path:string, init:RequestInit={}) {
  const response = await fetch(`${api}${path}`,{cache:'no-store',...init,headers:{Authorization:`Bearer ${await accessToken()}`,...init.headers}});
  if (!response.ok) throw new Error(`Box request failed (${response.status}).`);
  return response;
}
export type Entry = { id: string; name: string };

function raffleFolderId() {
  const folderId = process.env.BOX_FOLDER_ID?.trim() || '0';
  if (!/^\d+$/.test(folderId)) {
    throw new Error('BOX_FOLDER_ID must be a numeric Box folder ID.');
  }
  return folderId;
}

const tempFolderName = (sessionId: string) => `raffle-upload-${sessionId}`;

export type UploadSession = { folderId: string; sessionId: string };

export function parseUploadSession(body: unknown): UploadSession | null {
  const session = body as Partial<UploadSession> | null;
  if (
    typeof session?.folderId !== 'string' || !/^[1-9]\d{0,29}$/.test(session.folderId)
    || typeof session.sessionId !== 'string'
    || !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(session.sessionId)
  ) return null;
  return { folderId: session.folderId, sessionId: session.sessionId };
}

async function deleteTempFolder(folderId: string) {
  const response = await fetch(`${api}/folders/${folderId}?recursive=true`, {
    method: 'DELETE',
    headers: { Authorization: `Bearer ${await accessToken()}` },
  });
  if (!response.ok && response.status !== 404) {
    throw new Error(`Box could not remove the temporary folder (${response.status}).`);
  }
}

async function checkTempFolder(session: UploadSession) {
  const response = await fetch(`${api}/folders/${session.folderId}?fields=name,parent`, {
    cache: 'no-store',
    headers: { Authorization: `Bearer ${await accessToken()}` },
  });
  if (response.status === 404) return 'missing';
  if (!response.ok) throw new Error(`Box folder lookup failed (${response.status}).`);
  const folder = await response.json();
  return folder.name === tempFolderName(session.sessionId) && folder.parent?.id === raffleFolderId()
    ? 'matches' : 'invalid';
}

export async function discardUpload(session: UploadSession) {
  const folder = await checkTempFolder(session);
  if (folder === 'invalid') return false;
  if (folder === 'matches') await deleteTempFolder(session.folderId);
  return true;
}

export async function createUploadToken() {
  const sessionId = randomUUID();
  const subjectToken = await accessToken();
  const folder = await boxFetch('/folders', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: tempFolderName(sessionId), parent: { id: raffleFolderId() } }),
  });
  const { id: folderId } = await folder.json();
  try {
    const response = await fetch(tokenUrl, {
      method: 'POST',
      cache: 'no-store',
      body: new URLSearchParams({
        grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
        subject_token: subjectToken,
        subject_token_type: 'urn:ietf:params:oauth:token-type:access_token',
        scope: 'base_upload',
        resource: `${api}/folders/${folderId}`,
      }),
    });
    if (!response.ok) throw new Error(`Box token exchange failed (${response.status}).`);
    const data = await response.json();
    if (typeof data.access_token !== 'string' || !data.access_token) {
      throw new Error('Box did not return an upload token.');
    }
    return { folderId, sessionId, token: data.access_token as string };
  } catch (error) {
    await deleteTempFolder(folderId).catch(cleanupError => console.error('Box upload setup cleanup failed', cleanupError));
    throw error;
  }
}

const photoExtension = /\.(jpe?g|png|webp|gif)$/i;
const raffleMetadataPath = (id: string) => `/files/${id}/metadata/global/properties`;

async function readMetadata(path: string) {
  const response = await fetch(`${api}${path}`, {
    cache: 'no-store',
    headers: { Authorization: `Bearer ${await accessToken()}` },
  });
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Box metadata lookup failed (${response.status}).`);
  return response.json();
}

export async function registerPhoto(fileId: string, name: string, session: UploadSession) {
  const response = await boxFetch(`/files/${fileId}?fields=parent,name`);
  const file = await response.json();
  const extension = photoExtension.exec(file.name)?.[0].toLowerCase();
  if (!extension) return 'unsupported-format';

  const destination = raffleFolderId();
  const filename = `raffle-${session.sessionId}${extension}`;
  if (file.parent?.id === destination && file.name === filename) {
    const properties = await readMetadata(raffleMetadataPath(fileId));
    if (properties?.raffle_uploader_name !== name) return 'already-entered';
    if (!await discardUpload(session)) return 'wrong-folder';
    return 'saved';
  }

  if (file.parent?.id !== session.folderId || await checkTempFolder(session) !== 'matches') {
    return 'wrong-folder';
  }

  const result = await saveUploaderName(fileId, name);
  if (result !== 'saved') return result;

  await boxFetch(`/files/${fileId}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: filename, parent: { id: destination } }),
  });
  await deleteTempFolder(session.folderId);
  return 'saved';
}

async function saveUploaderName(fileId: string, name: string) {
  const path = raffleMetadataPath(fileId);
  const authorization = `Bearer ${await accessToken()}`;
  const metadata = await fetch(`${api}${path}`, {
    method: 'POST',
    headers: {
      Authorization: authorization,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ raffle_uploader_name: name }),
  });
  if (metadata.ok) return 'saved';
  if (metadata.status === 409) {
    const existing = await readMetadata(path);
    if (existing?.raffle_uploader_name) {
      return existing.raffle_uploader_name === name ? 'saved' : 'already-entered';
    }
    const updated = await fetch(`${api}${path}`, {
      method: 'PUT',
      headers: { Authorization: authorization, 'Content-Type': 'application/json-patch+json' },
      body: JSON.stringify([{ op: 'add', path: '/raffle_uploader_name', value: name }]),
    });
    if (updated.ok) return 'saved';
    throw new Error(`Box metadata update failed (${updated.status}).`);
  }
  throw new Error(`Box metadata creation failed (${metadata.status}).`);
}

type GalleryFile = {
  id: string;
  name: string;
  type: string;
  parent?: { id: string };
  metadata?: Record<string, Record<string, Record<string, unknown>>>;
};

function galleryFields() {
  return `id,type,name,parent,metadata.global.properties,metadata.enterprise_${process.env.BOX_ENTERPRISE_ID?.trim()}.raffle`;
}

function galleryEntry(file: GalleryFile): Entry | null {
  if (file.type !== 'file' || !photoExtension.test(file.name) || file.parent?.id !== raffleFolderId()) return null;
  const legacy = file.metadata?.[`enterprise_${process.env.BOX_ENTERPRISE_ID?.trim()}`]?.raffle;
  const name = file.metadata?.global?.properties?.raffle_uploader_name || legacy?.uploader_name;
  return typeof name === 'string' && name.trim() ? { id: file.id, name } : null;
}

// Share the folder listing with image requests handled by this server instance.
let listedEntries: { folder: string; expires: number; ids: Set<string> } | undefined;

export async function galleryEntries(): Promise<Entry[]> {
  const entries: Entry[] = [];
  const query = new URLSearchParams({ fields: galleryFields(), usemarker: 'true', limit: '1000' });
  let marker: string | null;
  do {
    const response = await boxFetch(`/folders/${raffleFolderId()}/items?${query}`);
    const page = await response.json() as { entries: GalleryFile[]; next_marker: string | null };
    for (const file of page.entries) {
      const entry = galleryEntry(file);
      if (entry) entries.push(entry);
    }
    marker = page.next_marker;
    if (marker) query.set('marker', marker);
  } while (marker);
  listedEntries = {
    folder: raffleFolderId(),
    expires: Date.now() + 60_000,
    ids: new Set(entries.map(entry => entry.id)),
  };
  return entries;
}

export async function galleryPhoto(id: string, fullSize: boolean) {
  const headers = { Authorization: `Bearer ${await accessToken()}` };
  const base = `${api}/files/${id}`;
  const recentlyListed = listedEntries && listedEntries.expires > Date.now()
    && listedEntries.folder === raffleFolderId() && listedEntries.ids.has(id);
  if (!recentlyListed || fullSize) {
    const info = await fetch(`${base}?fields=${galleryFields()}`, { headers, cache: 'no-store' });
    if (info.status === 404 || (info.ok && !galleryEntry(await info.json()))) {
      return new Response(null, { status: 404 });
    }
    if (!info.ok) throw new Error(`Box file lookup failed (${info.status}).`);
  }
  if (!fullSize) {
    const thumbnailUrl = `${base}/thumbnail.png?min_width=256&min_height=256&max_width=256&max_height=256`;
    // A new preview can return 202 before Box has finished generating it.
    for (let attempt = 0; attempt < 2; attempt++) {
      const thumb = await fetch(thumbnailUrl, { headers, cache: 'no-store' });
      if (thumb.status === 202 && attempt === 0) {
        const delay = Number(thumb.headers.get('retry-after') ?? 1);
        if (!Number.isFinite(delay) || delay > 2) break;
        await new Promise(resolve => setTimeout(resolve, Math.max(0.25, delay) * 1000));
        continue;
      }
      if (thumb.status !== 200) break;
      // Box may serve a valid thumbnail as application/octet-stream.
      const bytes = Buffer.from(await thumb.arrayBuffer());
      const png = bytes.subarray(0, 8).toString('hex') === '89504e470d0a1a0a';
      const jpeg = bytes.subarray(0, 3).toString('hex') === 'ffd8ff';
      if (png || jpeg) {
        return new Response(bytes, { headers: {
          'Content-Type': png ? 'image/png' : 'image/jpeg',
          'Cache-Control': 'private, max-age=3600',
          'X-Content-Type-Options': 'nosniff',
        } });
      }
      break;
    }
  }
  // Box can still be generating the thumbnail for a recent entry.
  const download = await fetch(`${base}/content`, { headers, redirect: 'manual', cache: 'no-store' });
  const location = download.headers.get('location');
  if (download.status !== 302 || !location) throw new Error('Box photo is unavailable.');
  return new Response(null, { status: 302, headers: { Location: location, 'Cache-Control': 'no-store' } });
}
