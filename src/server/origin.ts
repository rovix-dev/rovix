import { ApiError } from './errors';

/**
 * The address this site is reached at. Sign-in messages and app approvals carry it, so it must
 * never be one that a request made up: a message written for a look-alike would let that site
 * sign in here as its visitor.
 */
const twin = (h: string) => (h.startsWith('www.') ? [h, h.slice(4)] : [h, `www.${h}`]);
const ours = () => new Set([process.env.NEXT_PUBLIC_SITE_URL, process.env.VERCEL_PROJECT_PRODUCTION_URL, process.env.VERCEL_URL, process.env.VERCEL_BRANCH_URL].filter(Boolean).flatMap((u) => { try { return twin(new URL(u!.includes('://') ? u! : `https://${u}`).host); } catch { return []; } }));

export const hostOf = (req: Request) => req.headers.get('x-forwarded-host') ?? req.headers.get('host') ?? new URL(req.url).host;
export const originOf = (req: Request) => `${req.headers.get('x-forwarded-proto')?.split(',')[0] ?? new URL(req.url).protocol.replace(':', '')}://${hostOf(req)}`;
export function ownOrigin(req: Request): string {
  const known = ours(); if (known.size && !known.has(hostOf(req).toLowerCase())) throw new ApiError(421, 'wrong_address', 'Open Rovix at its own address to do this.');
  return originOf(req);
}
/** A browser says which site a request came from. No answer is fine: that is not a browser, and our cookie does not travel between sites. */
export function fromHere(req: Request): boolean {
  const from = req.headers.get('origin'); if (!from) return true;
  try { return new URL(from).host === hostOf(req); } catch { return false; }
}
