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
export type Entry = {id:string; name:string; image:string};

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
const legacyMetadataPath = (id: string) => `/files/${id}/metadata/enterprise/raffle`;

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

export async function randomEntry():Promise<Entry|null> {
  const folder=raffleFolderId();
  const r=await boxFetch(`/folders/${folder}/items?fields=id,name,type,thumbnail_url&limit=1000&sort=date&direction=DESC`);
  const data=await r.json();
  const images=(data.entries||[]).filter((f:any)=>f.type==='file' && photoExtension.test(f.name));
  while (images.length) {
    const [file] = images.splice(Math.floor(Math.random() * images.length), 1);
    const properties = await readMetadata(raffleMetadataPath(file.id));
    const name = properties?.raffle_uploader_name
      || (await readMetadata(legacyMetadataPath(file.id)))?.uploader_name;
    if (!name) continue;

    const download = await fetch(`${api}/files/${file.id}/content`, {
      cache: 'no-store',
      redirect: 'manual',
      headers: { Authorization: `Bearer ${await accessToken()}` },
    });
    const image = download.headers.get('location');
    if (download.status !== 302 || !image) throw new Error('Box did not return a photo URL.');
    return { id: file.id, name, image };
  }
  return null;
}
