import { createSerwistRoute } from '@serwist/turbopack';

/**
 * Builds the service worker into `/serwist/sw.js` during `next build` (a static file; nothing
 * runs per request). The list of files to save on install is every built script, style, font
 * and icon; `public/` is left out, it only holds test audio.
 */
const serwist = createSerwistRoute({
  swSrc: 'features/downloads/worker/sw.ts',
  globPatterns: ['.next/static/**/*.{js,css,woff2,svg,png,ico}'],
  useNativeEsbuild: true,
  esbuildOptions: { tsconfig: 'tsconfig.worker.json' },
});

export const dynamic = 'force-static';
export const dynamicParams = false;
export const revalidate = false;
export const { generateStaticParams, GET } = serwist;
