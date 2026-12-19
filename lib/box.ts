const api = 'https://api.box.com/2.0';
const tokenUrl = 'https://api.box.com/oauth2/token';
let cached: { token: string; expires: number } | null = null;

async function accessToken() {
  if (cached && cached.expires > Date.now() + 60_000) return cached.token;
  const id = process.env.BOX_CLIENT_ID;
  const secret = process.env.BOX_CLIENT_SECRET;
  if (!id || !secret) throw new Error('Set BOX_CLIENT_ID and BOX_CLIENT_SECRET to connect Box.');
  const form = new URLSearchParams({grant_type:'client_credentials',client_id:id,client_secret:secret,box_subject_type:'enterprise'});
  const response = await fetch(tokenUrl,{method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:form});
  const data = await response.json();
  if (!response.ok) throw new Error(data.error_description || 'Could not authenticate with Box.');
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
  const folderId = process.env.BOX_FOLDER_ID;
  if (!folderId || !/^\d+$/.test(folderId) || folderId === '0') {
    throw new Error('Set BOX_FOLDER_ID to a dedicated Box raffle folder.');
  }
  return folderId;
}

export async function createUploadToken() {
  const folderId = raffleFolderId();
  const response = await fetch(tokenUrl, {
    method: 'POST',
    cache: 'no-store',
    body: new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:token-exchange',
      subject_token: await accessToken(),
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
  return { folderId, token: data.access_token as string };
}

const photoExtension = /\.(jpe?g|png|webp|gif)$/i;
const raffleMetadataPath = (id: string) => `/files/${id}/metadata/enterprise/raffle`;

export async function registerPhoto(fileId: string, name: string) {
  const response = await boxFetch(`/files/${fileId}?fields=parent,name`);
  const file = await response.json();
  if (file.parent?.id !== raffleFolderId()) return 'wrong-folder';
  if (!photoExtension.test(file.name)) return 'unsupported-format';

  const path = raffleMetadataPath(fileId);
  const metadata = await fetch(`${api}${path}`, {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${await accessToken()}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({ uploader_name: name }),
  });
  if (metadata.ok) return 'saved';
  if (metadata.status === 409) {
    const existing = await boxFetch(path);
    return (await existing.json()).uploader_name === name ? 'saved' : 'already-entered';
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
    const metadata = await fetch(`${api}${raffleMetadataPath(file.id)}`, {
      cache: 'no-store',
      headers: { Authorization: `Bearer ${await accessToken()}` },
    });
    if (metadata.status === 404) continue;
    if (!metadata.ok) throw new Error(`Box metadata lookup failed (${metadata.status}).`);
    const { uploader_name: name } = await metadata.json();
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
