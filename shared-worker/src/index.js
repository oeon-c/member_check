function corsHeaders(origin, env) {
  return {
    'Access-Control-Allow-Origin': origin === env.ALLOWED_ORIGIN ? origin : 'null',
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

function safeEqual(left, right) {
  if (typeof left !== 'string' || typeof right !== 'string' || left.length !== right.length) return false;
  let diff = 0;
  for (let i = 0; i < left.length; i++) diff |= left.charCodeAt(i) ^ right.charCodeAt(i);
  return diff === 0;
}

function validState(state) {
  return state && typeof state === 'object' && !Array.isArray(state)
    && Array.isArray(state.semesters) && Array.isArray(state.events)
    && Array.isArray(state.templates) && state.profile
    && typeof state.profile === 'object' && !Array.isArray(state.profile);
}

export default {
  async fetch(request, env) {
    const origin = request.headers.get('Origin');
    const cors = corsHeaders(origin, env);
    if (origin !== env.ALLOWED_ORIGIN) return reply({ error: 'origin_not_allowed' }, 403, cors);
    if (request.method === 'OPTIONS') return reply(null, 204, cors);
    if (!env.DB || !env.APP_ACCESS_CODE) return reply({ error: 'shared_storage_not_configured' }, 503, cors);
    if (!safeEqual(request.headers.get('Authorization') || '', `Bearer ${env.APP_ACCESS_CODE}`)) {
      return reply({ error: 'unauthorized' }, 401, cors);
    }

    const url = new URL(request.url);
    if (url.pathname !== '/api/state') return reply({ error: 'not_found' }, 404, cors);

    try {
      if (request.method === 'GET') {
        const row = await env.DB.prepare('SELECT state_json, revision, updated_at FROM shared_state WHERE id = ?')
          .bind('main').first();
        if (!row) return reply({ error: 'state_not_found' }, 404, cors);
        if (Number(url.searchParams.get('since')) === row.revision) return reply(null, 204, cors);
        return reply({ state: JSON.parse(row.state_json), revision: row.revision, updatedAt: row.updated_at }, 200, cors);
      }

      if (request.method === 'PUT') {
        const text = await request.text();
        if (new TextEncoder().encode(text).length > 1_800_000) return reply({ error: 'state_too_large' }, 413, cors);
        const body = JSON.parse(text);
        if (!validState(body?.state) || !Number.isInteger(body.expectedRevision) || body.expectedRevision < 0) {
          return reply({ error: 'invalid_state' }, 400, cors);
        }
        const updatedAt = new Date().toISOString();
        let result;
        if (body.expectedRevision === 0) {
          result = await env.DB.prepare(`INSERT INTO shared_state (id, state_json, revision, updated_at)
            VALUES (?, ?, 1, ?) ON CONFLICT(id) DO NOTHING`)
            .bind('main', JSON.stringify(body.state), updatedAt).run();
          if (result.meta.changes !== 1) return reply({ error: 'revision_conflict' }, 409, cors);
          return reply({ revision: 1, updatedAt }, 200, cors);
        }
        result = await env.DB.prepare(`UPDATE shared_state SET state_json = ?, revision = revision + 1, updated_at = ?
          WHERE id = ? AND revision = ?`)
          .bind(JSON.stringify(body.state), updatedAt, 'main', body.expectedRevision).run();
        if (result.meta.changes !== 1) return reply({ error: 'revision_conflict' }, 409, cors);
        return reply({ revision: body.expectedRevision + 1, updatedAt }, 200, cors);
      }

      return reply({ error: 'method_not_allowed' }, 405, cors);
    } catch {
      return reply({ error: 'shared_storage_failed' }, 500, cors);
    }
  },
};
