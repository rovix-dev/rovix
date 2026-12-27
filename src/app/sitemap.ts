import type { MetadataRoute } from 'next';
import { DOCS } from '@/content/docs';
import { SITE } from '@/content/site';
export default function sitemap(): MetadataRoute.Sitemap { return ['', '/product', '/developers', '/analytics', '/token', '/docs', ...DOCS.map((d) => `/docs/${d.slug}`), '/legal/terms', '/legal/privacy'].map((p) => ({ url: SITE + p })); }
