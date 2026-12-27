import { oauth } from '@/server/mcp';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export { oauth as GET, oauth as POST, oauth as OPTIONS };
