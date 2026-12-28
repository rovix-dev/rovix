import { after } from 'next/server';
import { chargeIfNear, unsettled } from '@/server/models';
import { openai } from '@/server/openai';
import { runJobsIfDue } from '@/server/jobs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

async function run(req: Request) {
  const res = await openai(req);
  // Wait for a stream to be settled, charge what is due if it is near the limit, and then the usual jobs.
  if (res.ok && req.method === 'POST') after(() => Promise.resolve(unsettled.get(res)).then(() => { const a = res.headers.get('x-rovix-call'); return a ? chargeIfNear(a) : undefined; }).catch((e) => console.error('charging after a call:', e)).then(() => runJobsIfDue()).catch((e) => console.error('background jobs:', e)));
  return res;
}
export { run as GET, run as POST, run as OPTIONS };
