import type { MetadataRoute } from 'next';

const SITE_URL = process.env.NEXT_PUBLIC_SITE_URL || 'https://bunahub.pro.et';

export default function robots(): MetadataRoute.Robots {
  return {
    rules: [
      {
        userAgent: '*',
        allow: ['/', '/support', '/terms', '/privacy', '/favicon.ico', '/icon-192.png', '/icon-512.png'],
        disallow: ['/manager', '/account', '/profile', '/api/'],
      },
    ],
    sitemap: `${SITE_URL}/sitemap.xml`,
  };
}
