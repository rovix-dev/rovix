import { after } from 'next/server';
import { handle } from '@/server/api';
import { missingSetup } from '@/server/env';
import { runJobsIfDue } from '@/server/jobs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

async function POST(req: Request) {
  const res = await handle(req);
  if (res.ok && !missingSetup().length) after(() => runJobsIfDue().catch((e) => console.error('background jobs:', e)));
  return res;
}
export { handle as GET, POST, handle as PUT, handle as PATCH, handle as DELETE };
