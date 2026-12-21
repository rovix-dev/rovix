/** The Rovix mark: money, a ring that holds it, and the one way out. */
export const RING = 'M1230 551A617 617 0 1 1 1158 322L1006 493L1158 630ZM617 221A396 396 0 1 0 617 1013A396 396 0 1 0 617 221Z';

export function Mark({ size = 32, ring = 'currentColor', ball = 'var(--blue)', title }: { size?: number; ring?: string; ball?: string; title?: string }) {
  return (
    <svg width={size} height={size} viewBox="0 0 1234 1234" role={title ? 'img' : undefined} aria-label={title} aria-hidden={title ? undefined : true}>
      <path d={RING} fill={ring} fillRule="evenodd" /><circle cx="705" cy="543" r="184" fill={ball} />
    </svg>
  );
}
