// Static file /gallery-pool.json: the photo pool the homepage carousel reads
// after load to add a different set of photos on every visit. Written once at
// build time from src/data/gallery-pool.json; nothing is fetched to build it.
import type { APIRoute } from 'astro';
import { clientPool } from '../lib/gallery-pool';

export const GET: APIRoute = () =>
  new Response(JSON.stringify(clientPool()), {
    headers: { 'Content-Type': 'application/json; charset=utf-8' },
  });
