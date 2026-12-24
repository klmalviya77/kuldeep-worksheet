/**
 * Optional Cloudflare Worker API for PDF upload/download/delete using R2.
 * Deploy with: npx wrangler deploy
 */
export interface Env {
  PDF_BUCKET: R2Bucket;
  SUPABASE_URL: string;
  SUPABASE_ANON_KEY: string;
  ALLOWED_ORIGIN?: string;
}

function corsHeaders(origin = '*'): HeadersInit {
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers': 'Authorization, Content-Type, X-File-Name'
  };
}

async function verifyUser(request: Request, env: Env): Promise<boolean> {
  const auth = request.headers.get('Authorization');
  if (!auth?.startsWith('Bearer ')) return false;
  const res = await fetch(`${env.SUPABASE_URL}/auth/v1/user`, {
    headers: {
      Authorization: auth,
      apikey: env.SUPABASE_ANON_KEY
    }
  });
  return res.ok;
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    const origin = env.ALLOWED_ORIGIN || '*';
    if (request.method === 'OPTIONS') {
      return new Response(null, { status: 204, headers: corsHeaders(origin) });
    }

    const authorized = await verifyUser(request, env);
    if (!authorized) {
      return new Response('Unauthorized', { status: 401, headers: corsHeaders(origin) });
    }

    const url = new URL(request.url);

    if (url.pathname === '/upload' && request.method === 'POST') {
      const key = `${Date.now().toString(36)}-${crypto.randomUUID()}.pdf`;
      await env.PDF_BUCKET.put(key, request.body, {
        httpMetadata: { contentType: 'application/pdf' }
      });
      return new Response(key, { status: 200, headers: corsHeaders(origin) });
    }

    if (url.pathname === '/file' && request.method === 'GET') {
      const key = url.searchParams.get('key');
      if (!key) return new Response('Missing key', { status: 400, headers: corsHeaders(origin) });
      const obj = await env.PDF_BUCKET.get(key);
      if (!obj) return new Response('File not found', { status: 404, headers: corsHeaders(origin) });
      const headers = new Headers(corsHeaders(origin));
      headers.set('Content-Type', 'application/pdf');
      return new Response(obj.body, { status: 200, headers });
    }

    if (url.pathname === '/file' && request.method === 'DELETE') {
      const key = url.searchParams.get('key');
      if (!key) return new Response('Missing key', { status: 400, headers: corsHeaders(origin) });
      await env.PDF_BUCKET.delete(key);
      return new Response('Deleted', { status: 200, headers: corsHeaders(origin) });
    }

    return new Response('Not Found', { status: 404, headers: corsHeaders(origin) });
  }
};
