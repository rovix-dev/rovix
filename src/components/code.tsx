'use client';
import { useState } from 'react';

export function Code({ children, label = 'Code' }: { children: string; label?: string }) {
  const [state, set] = useState<'Copy' | 'Copied' | 'Select the text to copy it'>('Copy');
  const copy = async () => { try { await navigator.clipboard.writeText(children); set('Copied'); } catch { set('Select the text to copy it'); } setTimeout(() => set('Copy'), 1800); };
  return <div className="codebox"><pre className="code" tabIndex={0} aria-label={label}><code>{children}</code></pre><button type="button" onClick={copy} aria-live="polite">{state}</button></div>;
}
