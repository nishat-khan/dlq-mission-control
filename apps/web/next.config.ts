import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  transpilePackages: ['@dlq/shared'],
};

export default nextConfig;
