import { DocsNav } from '@/components/docs-nav';
import { DOCS } from '@/content/docs';
export default function Layout({ children }: { children: React.ReactNode }) {
  return <div className="docs"><DocsNav items={DOCS.map(({ slug, title, group }) => ({ slug, title, group }))} />{children}</div>;
}
