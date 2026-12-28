import type { Metadata } from 'next';
import { Console } from '@/console/console';
import '../../(site)/site.css';
import '@/console/console.css';
export const metadata: Metadata = { title: 'Console', description: 'Fund your account, add agents and set their limits.' };

/** The page itself is the same for everyone, so it is built once and moving between screens needs no server. */
export const dynamic = 'force-static';
export const generateStaticParams = () => ['', 'money', 'credits', 'agents', 'payments', 'selling', 'settings', 'allow', 'trade', 'admin'].map((v) => ({ view: v ? [v] : [] }));

/** Asks who is signed in while the page's code is still on its way. */
const EARLY = "window.__rovix=fetch('/api/v1/session').then(function(r){return r.ok?r.json():null}).catch(function(){return null})";
export default function Page() { return <><script dangerouslySetInnerHTML={{ __html: EARLY }} /><Console /></>; }
