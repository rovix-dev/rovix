import type { Metadata } from 'next';
import { Console } from '@/console/console';
import '../../(site)/site.css';
import '@/console/console.css';
export const metadata: Metadata = { title: 'Console', description: 'Fund your account, add agents and set their limits.' };
export default function Page() { return <Console />; }
