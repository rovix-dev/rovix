import type { Metadata } from 'next';
import Link from 'next/link';
import { DOCS } from '@/content/docs';
export const metadata: Metadata = { title: 'Documentation', description: 'Guides and reference for Rovix accounts, agents, payments, credits and the API.' };
export default function Docs() {
  return <article className="doc"><h1 className="d d2">Documentation</h1><p className="lede">New here? <Link href="/docs/getting-started">Getting started</Link> takes about ten minutes.</p><table className="rows"><tbody>{DOCS.map((d) => <tr key={d.slug}><th scope="row"><Link href={`/docs/${d.slug}`}>{d.title}</Link></th><td>{d.about}</td></tr>)}</tbody></table></article>;
}
