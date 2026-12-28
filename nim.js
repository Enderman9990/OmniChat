'use strict';

// NVIDIA's API refuses a browser's permission check, so the page cannot call it
// itself. Its requests come here instead, and leave from the main process with
// the key put in. Only the app's own page is answered: it asks at an address
// made up fresh for each run, which no other page is told. (Electron sends no
// Origin header here, so that cannot be what tells them apart.)
const BASE = 'https://integrate.api.nvidia.com';
const SCHEME = 'omni-nim';

function createNim({ origin, host, keys, fetch }) {
  const cors = { 'Access-Control-Allow-Origin': origin, 'Access-Control-Allow-Headers': 'authorization, content-type', 'Access-Control-Allow-Methods': 'GET, POST', 'Access-Control-Expose-Headers': '*' };
  return async (request) => {
    const { hostname, pathname, search } = new URL(request.url);
    const from = request.headers.get('origin');
    if (!host || hostname !== host || (from && from !== origin)) return new Response(null, { status: 403 });
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
    const url = `${BASE}${pathname}${search}`;
    const sent = {};
    for (const [name, header] of [['Authorization', 'authorization'], ['Content-Type', 'content-type']]) {
      if (request.headers.get(header)) sent[name] = request.headers.get(header);
    }
    const answer = await fetch(url, {
      method: request.method,
      headers: keys().headers(url, sent),
      body: request.method === 'POST' ? await request.text() : undefined,
      signal: request.signal
    });
    const headers = new Headers(answer.headers);
    // The body arrives already unpacked.
    for (const name of ['content-encoding', 'content-length']) headers.delete(name);
    for (const [name, value] of Object.entries(cors)) headers.set(name, value);
    return new Response(answer.body, { status: answer.status, headers });
  };
}

module.exports = { createNim, SCHEME };
