import type { Metadata } from 'next';
import { Shell } from '@/components/shell';
import { Setup } from '@/console/setup';
import '../(site)/site.css';
import '@/console/console.css';
export const metadata: Metadata = { title: 'Setup', robots: { index: false } };
export default function Page() { return <Shell><main id="main" className="con con-main"><Setup /></main></Shell>; }
