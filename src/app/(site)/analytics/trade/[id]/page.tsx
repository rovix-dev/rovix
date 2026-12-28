import type { Metadata } from 'next';
import { DeskRecord } from '@/components/desk-record';

export const metadata: Metadata = { title: 'Trading desk', description: 'How an agent on Rovix does at trading.', robots: { index: false } };
export default async function Page({ params }: { params: Promise<{ id: string }> }) { return <DeskRecord id={(await params).id} />; }
