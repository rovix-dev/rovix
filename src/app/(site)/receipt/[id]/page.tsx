import type { Metadata } from 'next';
import { ReceiptView } from '@/components/receipt';
export const metadata: Metadata = { title: 'Receipt', description: 'A signed Rovix payment receipt.', robots: { index: false } };
export default async function Page({ params }: { params: Promise<{ id: string }> }) { return <article className="legal"><h1 className="d d2">Receipt</h1><ReceiptView id={(await params).id} /></article>; }
