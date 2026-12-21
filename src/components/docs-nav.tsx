'use client';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';

export function DocsNav({ items }: { items: { slug: string; title: string; group: string }[] }) {
  const path = usePathname(), router = useRouter(), groups = [...new Set(items.map((i) => i.group))];
  return (
    <>
      <nav className="docs-nav" aria-label="Documentation"><div>{groups.map((g) => <div key={g}><p>{g}</p><ul>{items.filter((i) => i.group === g).map((i) => <li key={i.slug}><Link href={`/docs/${i.slug}`} aria-current={path === `/docs/${i.slug}` ? 'page' : undefined}>{i.title}</Link></li>)}</ul></div>)}</div></nav>
      <div className="docs-pick"><label className="sr" htmlFor="pick">Choose a page</label>
        <select id="pick" value={path} onChange={(e) => router.push(e.target.value)}><option value="/docs">All documentation</option>{groups.map((g) => <optgroup key={g} label={g}>{items.filter((i) => i.group === g).map((i) => <option key={i.slug} value={`/docs/${i.slug}`}>{i.title}</option>)}</optgroup>)}</select></div>
    </>
  );
}
