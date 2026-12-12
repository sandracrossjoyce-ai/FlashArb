import type { NextConfig } from 'next';

const nextConfig: NextConfig = {
  reactStrictMode: true,
  transpilePackages: ['@fla/shared'],
  webpack: (config) => {
    // MetaMask SDK optionally imports React Native storage. It is unused by the
    // injected-only connector and does not exist in a browser build.
    config.resolve.fallback = {
      ...config.resolve.fallback,
      '@react-native-async-storage/async-storage': false,
    };
    return config;
  },
};

export default nextConfig;
