import { after } from 'next/server';
import { openai } from '@/server/openai';
import { runJobsIfDue } from '@/server/jobs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

async function run(req: Request) {
  const res = await openai(req);
  if (res.ok && req.method === 'POST') after(() => runJobsIfDue().catch((e) => console.error('background jobs:', e)));
  return res;
}
export { run as GET, run as POST, run as OPTIONS };
