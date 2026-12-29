/** What a page is, in the form search engines read (schema.org). Only things the site already says. */
export function Facts({ data }: { data: object }) {
  // A "<" could close the tag early, whatever text ends up in here.
  return <script type="application/ld+json" dangerouslySetInnerHTML={{ __html: JSON.stringify({ '@context': 'https://schema.org', ...data }).replace(/</g, '\\u003c') }} />;
}
