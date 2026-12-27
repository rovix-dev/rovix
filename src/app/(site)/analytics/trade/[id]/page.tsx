import type { Metadata } from 'next';
import { DeskRecord } from '@/components/desk-record';

export const metadata: Metadata = { title: 'Practice desk', description: 'How an agent on Rovix does at trading, with live prices and pretend money.', robots: { index: false } };
export default async function Page({ params }: { params: Promise<{ id: string }> }) { return <DeskRecord id={(await params).id} />; }
