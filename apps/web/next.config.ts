import type { NextConfig } from "next";
import { readFileSync } from "node:fs";
import createNextIntlPlugin from "next-intl/plugin";

const withNextIntl = createNextIntlPlugin("./i18n/request.ts");

const appUrl = process.env.NEXT_PUBLIC_APP_URL;
const devOrigins = appUrl ? [new URL(appUrl).hostname] : [];

// Every workspace package the app depends on ships TypeScript source, so
// adding a country package needs only its dependency line.
const { dependencies } = JSON.parse(
  readFileSync(new URL("./package.json", import.meta.url), "utf8"),
) as { dependencies: Record<string, string> };
const workspacePackages = Object.keys(dependencies).filter((name) =>
  name.startsWith("@opentab/"),
);

const nextConfig: NextConfig = {
  // Local e2e builds into its own dir (NEXT_DIST_DIR=.next-e2e in
  // playwright.config.ts) so they never overwrite a running `next dev`.
  distDir: process.env.NEXT_DIST_DIR || ".next",
  allowedDevOrigins: devOrigins,
  transpilePackages: workspacePackages,
  // The package build runs in the worker; keep archiver out of the bundle.
  serverExternalPackages: ["archiver"],
  experimental: {
    // The default body limit is 1 MB, too small for a phone photo of a
    // receipt. The upload action itself refuses files over 10 MiB.
    serverActions: { bodySizeLimit: "11mb" },
    // Middleware buffers the request body first and cuts it at 10 MB by
    // default, so a 10 MiB file would reach the action truncated.
    middlewareClientMaxBodySize: "11mb",
  },
  async redirects() {
    return [
      {
        source: "/settings/company",
        destination: "/settings/organisation",
        permanent: true,
      },
      {
        source: "/settings/mydata",
        destination: "/settings/integrations/mydata",
        permanent: true,
      },
      {
        source: "/settings/ai",
        destination: "/settings/integrations/ai",
        permanent: true,
      },
      // Not permanent: the page moves again if Documents returns as a list.
      {
        source: "/documents",
        destination: "/inbox",
        permanent: false,
      },
    ];
  },
  webpack: (config) => {
    config.resolve.extensionAlias = {
      ".js": [".ts", ".js"],
      ".mjs": [".mts", ".mjs"],
    };
    // Ensure PostCSS runs before css-loader resolves @import "tailwindcss"
    config.module.rules.forEach((rule: any) => {
      if (rule.oneOf) {
        rule.oneOf.forEach((r: any) => {
          if (r.use && Array.isArray(r.use)) {
            r.use.forEach((use: any) => {
              if (use.loader?.includes("css-loader") && use.options) {
                use.options.importLoaders = 1;
              }
            });
          }
        });
      }
    });
    return config;
  },
};

export default withNextIntl(nextConfig);
