import type { Metadata } from 'next';
import { AgentRecord } from '@/components/agent-record';

export const metadata: Metadata = { title: 'Agent record', description: 'The daily statements of one agent on Rovix, posted on Base.', robots: { index: false } };
export default async function Page({ params }: { params: Promise<{ id: string }> }) { return <AgentRecord id={(await params).id} />; }
