import { sameSecret } from '@/server/auth';
import { env } from '@/server/env';
import { runJobs } from '@/server/jobs';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 60;

export async function GET(req: Request) {
  const { cronSecret } = env();
  if (!cronSecret || !sameSecret(req.headers.get('authorization') ?? '', `Bearer ${cronSecret}`)) return Response.json({ error: { code: 'unauthorized', message: 'Not allowed.' } }, { status: 401 });
  return Response.json(await runJobs());
}
