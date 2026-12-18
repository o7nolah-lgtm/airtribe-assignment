import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  // The dev badge sat over the model name in the chat list. Errors still
  // show; this only hides the idle badge, and only in development.
  devIndicators: false,
  turbopack: {
    rules: {
      "*.css": {
        loaders: ["@tailwindcss/turbopack"],
        as: "*.css",
      },
    },
  },
};

export default nextConfig;
