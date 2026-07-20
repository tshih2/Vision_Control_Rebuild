import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // No secrets here. All provider configuration lives in server-only
  // environment variables (see .env.example). Never use NEXT_PUBLIC_ for them.
};

export default nextConfig;
