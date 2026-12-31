import { after } from 'next/server';
import { missingSetup } from '@/server/env';
import { runJobsIfDue } from '@/server/jobs';
import { mcp } from '@/server/mcp';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 120;
async function POST(req: Request) {
  const res = await mcp(req);
  if (res.status === 200 && !missingSetup().length) after(() => runJobsIfDue().catch((e) => console.error('background jobs:', e)));
  return res;
}
export { mcp as GET, POST, mcp as OPTIONS };
