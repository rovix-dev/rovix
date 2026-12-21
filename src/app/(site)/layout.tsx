import { Footer, Shell } from '@/components/shell';
import './site.css';

export default function SiteLayout({ children }: { children: React.ReactNode }) {
  return <Shell><main id="main">{children}</main><Footer /></Shell>;
}
