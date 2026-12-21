import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { DOCS } from '@/content/docs';
type P = { params: Promise<{ slug: string }> };
export const dynamicParams = false;
export const generateStaticParams = () => DOCS.map(({ slug }) => ({ slug }));
export async function generateMetadata({ params }: P): Promise<Metadata> { const { slug } = await params; const doc = DOCS.find((x) => x.slug === slug); return doc ? { title: doc.title, description: doc.about } : {}; }
export default async function Page({ params }: P) {
  const { slug } = await params, i = DOCS.findIndex((d) => d.slug === slug); if (i < 0) notFound();
  const d = DOCS[i], next = DOCS[i + 1], prev = DOCS[i - 1];
  return <article className="doc"><h1 className="d d2">{d.title}</h1>{d.body}<nav className="doc-next" aria-label="More pages">{prev ? <Link className="link" href={`/docs/${prev.slug}`}>Back: {prev.title}</Link> : <span />}{next && <Link className="link" href={`/docs/${next.slug}`}>Next: {next.title}</Link>}</nav></article>;
}
