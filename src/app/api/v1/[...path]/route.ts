import { after } from 'next/server';
import { handle } from '@/server/api';
import { missingSetup } from '@/server/env';
import { runJobsIfDue } from '@/server/jobs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

/** The public record is looked at every hour by a schedule, so it also keeps the hourly seals going when nothing else does. */
async function GET(req: Request) {
  const res = await handle(req);
  if (res.ok && new URL(req.url).pathname.endsWith('/record') && !missingSetup().length) after(() => runJobsIfDue().catch((e) => console.error('background jobs:', e)));
  return res;
}
async function POST(req: Request) {
  const res = await handle(req);
  if (res.ok && !missingSetup().length) after(() => runJobsIfDue().catch((e) => console.error('background jobs:', e)));
  return res;
}
export { GET, POST, handle as OPTIONS, handle as PUT, handle as PATCH, handle as DELETE };
