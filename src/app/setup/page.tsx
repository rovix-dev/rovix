import type { Metadata } from 'next';
import { notFound } from 'next/navigation';
import { Shell } from '@/components/shell';
import { Setup } from '@/console/setup';
import { NotDeployed, getContracts } from '@/server/chain';
import { missingSetup } from '@/server/env';
import '../(site)/site.css';
import '@/console/console.css';
export const metadata: Metadata = { title: 'Setup', robots: { index: false } };
export const dynamic = 'force-dynamic';
/** Only for a copy that is not connected yet. Once it is, there is nothing here for anyone. */
export default async function Page() {
  if (!missingSetup().length && await getContracts().then(() => true, (e) => !(e instanceof NotDeployed))) notFound();
  return <Shell><main id="main" className="con con-main"><Setup /></main></Shell>;
}
