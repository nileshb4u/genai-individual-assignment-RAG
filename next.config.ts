import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // neo4j-driver uses Node APIs; keep it out of the bundler.
  serverExternalPackages: ["neo4j-driver"],
};

export default nextConfig;
