import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { Facts } from '@/components/facts';
import { DOCS } from '@/content/docs';
import { SITE } from '@/content/site';
type P = { params: Promise<{ slug: string }> };
export const dynamicParams = false;
export const generateStaticParams = () => DOCS.map(({ slug }) => ({ slug }));
export async function generateMetadata({ params }: P): Promise<Metadata> { const { slug } = await params; const doc = DOCS.find((x) => x.slug === slug); return doc ? { title: doc.title, description: doc.about } : {}; }
export default async function Page({ params }: P) {
  const { slug } = await params, i = DOCS.findIndex((d) => d.slug === slug); if (i < 0) notFound();
  const d = DOCS[i], next = DOCS[i + 1], prev = DOCS[i - 1];
  const url = `${SITE}/docs/${d.slug}`, facts = { '@graph': [
    { '@type': 'TechArticle', headline: d.title, description: d.about, url, inLanguage: 'en', isPartOf: { '@id': `${SITE}/#site` }, publisher: { '@id': `${SITE}/#rovix` } },
    { '@type': 'BreadcrumbList', itemListElement: [{ '@type': 'ListItem', position: 1, name: 'Documentation', item: `${SITE}/docs` }, { '@type': 'ListItem', position: 2, name: d.title, item: url }] },
  ] };
  return <article className="doc"><Facts data={facts} /><h1 className="d d2">{d.title}</h1>{d.body}<nav className="doc-next" aria-label="More pages">{prev ? <Link className="link" href={`/docs/${prev.slug}`}>Back: {prev.title}</Link> : <span />}{next && <Link className="link" href={`/docs/${next.slug}`}>Next: {next.title}</Link>}</nav></article>;
}
