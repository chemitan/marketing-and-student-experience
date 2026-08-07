import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/** @type {import('next').NextConfig} */
const nextConfig = {
  // Keep Turbopack rooted on this package (repo has a parent lockfile noise otherwise).
  turbopack: {
    root: __dirname,
  },
  async rewrites() {
    const apiOrigin = process.env.API_PROXY_ORIGIN || 'http://127.0.0.1:5001';
    return [
      {
        source: '/api/:path*',
        destination: `${apiOrigin}/api/:path*`,
      },
    ];
  },
};

export default nextConfig;
