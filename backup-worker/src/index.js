const backupPath = 'backups/member-check.enc.json';
// Keep the base64-encoded GitHub Contents API payload below its 1 MiB limit.
const maxPayloadBytes = 700 * 1024;

function corsHeaders(origin, env) {
  const allowed = origin && origin === env.ALLOWED_ORIGIN ? origin : 'null';
  return {
    'Access-Control-Allow-Origin': allowed,
    'Access-Control-Allow-Methods': 'GET, PUT, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type',
    'Access-Control-Max-Age': '86400',
    'Vary': 'Origin',
  };
}

function reply(body, status, cors) {
  return new Response(body === null ? null : JSON.stringify(body), {
    status,
    headers: { ...cors, ...(body === null ? {} : { 'Content-Type': 'application/json; charset=utf-8' }) },
  });
}

function toBase64(text) {
  const bytes = new TextEncoder().encode(text);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

function fromBase64(value) {
  const binary = atob(value.replace(/\s/g, ''));
  return new TextDecoder().decode(Uint8Array.from(binary, (char) => char.charCodeAt(0)));
}

function safeEqual(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string' || left.length !== right.length) return false;
  let result = 0;
  for (let i = 0; i < left.length; i++) result |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return result === 0;
}

function githubHeaders(env, json = false) {
  return {
    Authorization: `Bearer ${env.GITHUB_TOKEN}`,
    Accept: 'application/vnd.github+json',
    'X-GitHub-Api-Version': '2022-11-28',
    ...(json ? { 'Content-Type': 'application/json' } : {}),
  };
}

function fileUrl(env) {
  return `https://api.github.com/repos/${encodeURIComponent(env.GITHUB_OWNER)}/${encodeURIComponent(env.GITHUB_REPO)}/contents/${backupPath}`;
}

async function getBackup(env) {
  const response = await fetch(fileUrl(env), { headers: githubHeaders(env) });
  if (response.status === 404) return { missing: true };
  if (!response.ok) throw new Error('Git repository read failed');
  const file = await response.json();
  const envelope = JSON.parse(fromBase64(file.content || ''));
  if (envelope?.version !== 1 || typeof envelope.iv !== 'string' || typeof envelope.ciphertext !== 'string') {
    throw new Error('Stored backup format is invalid');
  }
  return { envelope };
}

async function putBackup(env, envelope) {
  const url = fileUrl(env);
  const current = await fetch(url, { headers: githubHeaders(env) });
  let sha;
  if (current.ok) sha = (await current.json()).sha;
  else if (current.status !== 404) throw new Error('Git repository lookup failed');

  const body = {
    message: 'Update encrypted member check backup',
    content: toBase64(JSON.stringify(envelope)),
    branch: env.GITHUB_BRANCH || 'main',
    ...(sha ? { sha } : {}),
  };
  const saved = await fetch(url, { method: 'PUT', headers: githubHeaders(env, true), body: JSON.stringify(body) });
  if (!saved.ok) throw new Error('Git repository write failed');
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin');
    const cors = corsHeaders(origin, env);
    if (origin !== env.ALLOWED_ORIGIN) return reply({ error: 'origin_not_allowed' }, 403, cors);
    if (request.method === 'OPTIONS') return reply(null, 204, cors);
    if (!env.BACKUP_TOKEN || !env.GITHUB_TOKEN || !env.GITHUB_OWNER || !env.GITHUB_REPO) {
      return reply({ error: 'backup_not_configured' }, 503, cors);
    }
    if (!safeEqual(request.headers.get('Authorization') || '', `Bearer ${env.BACKUP_TOKEN}`)) {
      return reply({ error: 'unauthorized' }, 401, cors);
    }

    const url = new URL(request.url);
    if (url.pathname !== '/backup') return reply({ error: 'not_found' }, 404, cors);
    try {
      if (request.method === 'GET') {
        const result = await getBackup(env);
        return result.missing
          ? reply({ error: 'backup_not_found' }, 404, cors)
          : reply(result.envelope, 200, cors);
      }
      if (request.method === 'PUT') {
        const text = await request.text();
        if (new TextEncoder().encode(text).length > maxPayloadBytes) return reply({ error: 'too_large' }, 413, cors);
        const envelope = JSON.parse(text);
        if (envelope?.version !== 1 || typeof envelope.iv !== 'string' || typeof envelope.ciphertext !== 'string') {
          return reply({ error: 'invalid_backup' }, 400, cors);
        }
        await putBackup(env, envelope);
        return reply({ saved: true }, 200, cors);
      }
      return reply({ error: 'method_not_allowed' }, 405, cors);
    } catch {
      return reply({ error: 'backup_operation_failed' }, 502, cors);
    }
  },
};
