import type { NextConfig } from "next";

// The native worker runs outside webpack for both Server Actions and streamed downloads.
const firebirdRuntimeFiles = [
  "./scripts/firebird-probe.cjs",
  "./scripts/firebird-catalog*.cjs",
  "./node_modules/{node-firebird-driver-native,node-firebird-driver,node-firebird-native-api}/{package.json,dist/lib/**/*.js}",
  "./node_modules/node-firebird-native-api/build/Release/addon.node",
  "./node_modules/bindings/{package.json,bindings.js}",
  "./node_modules/file-uri-to-path/{package.json,index.js}",
];

const config: NextConfig = {
  poweredByHeader: false,
  logging: { incomingRequests: { ignore: [/^\/login\/google\/callback(?:[/?]|$)/] } },
  // A single Node instance serves the UI and its Server Actions.
  output: "standalone",
  outputFileTracingIncludes: {
    "/": firebirdRuntimeFiles,
    "/firebird/metadata-download": firebirdRuntimeFiles,
  },
  async headers() {
    return [{
      source: "/:path*",
      headers: [
        { key: "Referrer-Policy", value: "no-referrer" },
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "X-Frame-Options", value: "DENY" }
      ]
    }];
  }
};
export default config;
