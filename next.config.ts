import type { NextConfig } from "next";

const nextConfig: NextConfig = {
    // `npm run check` builds into .next-check so it can run while `next dev` holds .next.
    // Two processes writing one .next corrupt each other's output.
    distDir: process.env.NEXT_DIST_DIR || ".next",
};

export default nextConfig;
