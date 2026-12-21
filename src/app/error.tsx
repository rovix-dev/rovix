'use client';
export default function Error({ reset }: { reset: () => void }) {
  return <main id="main" style={{ padding: '12vh 6vw', display: 'grid', gap: 24, justifyItems: 'start' }}><h1 className="d d2">Something broke on this page</h1><p className="lede">Your money and limits are not affected. They live on Base, not on this page.</p><button className="btn" type="button" onClick={reset}>Try again</button></main>;
}
