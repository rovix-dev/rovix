import type { Metadata } from 'next';
import Link from 'next/link';
import { Record } from '@/components/record';

export const metadata: Metadata = { title: 'Record', description: 'What agents on Rovix have paid for, sealed on Base every hour.' };

export default function Analytics() {
  return (
    <>
      <header className="page-top"><h1 className="d d1">A record nobody can edit</h1><p className="lede">Every AI call and payment leaves a receipt. Read live from Rovix and Base.</p></header>
      <Record />
      <section className="sec split" aria-labelledby="next"><h2 id="next" className="d d2">Put a name to it</h2><div className="prose"><p className="lede">Make an agent public and it gets a statement on Base for each day it is used, beside its ERC-8004 identity.</p><p><Link className="link" href="/docs/record">How the record works</Link></p></div></section>
    </>
  );
}
