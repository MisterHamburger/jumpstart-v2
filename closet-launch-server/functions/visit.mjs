// Counts one visit to jumpstartdeals.co. Stores only the day and the source: no IP address, cookie or device details.
import { getStore } from '@netlify/blobs';

const BOT = /bot|crawl|spider|slurp|preview|facebookexternalhit|whatsapp|headless|lighthouse|curl|python|wget/i;

export default async req => {
  if (req.method !== 'POST') return new Response(null, { status: 405 });
  if (BOT.test(req.headers.get('user-agent') || 'bot')) return new Response(null, { status: 204 });
  const raw = (await req.text()).slice(0, 60).toLowerCase();
  const source = raw.replace(/[^a-z0-9.-]+/g, '-').replace(/^[-.]+|[-.]+$/g, '').slice(0, 40) || 'direct';
  const day = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Chicago' });
  // One small record per visit, so simultaneous visits never overwrite each other.
  await getStore('visits').set(`${day}/${source}/${crypto.randomUUID()}`, '1');
  return new Response(null, { status: 204 });
};

export const config = { path: '/api/visit' };
