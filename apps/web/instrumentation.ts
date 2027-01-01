// Runs once at Next.js server boot. Used to fail fast on misconfigured
// secrets before any request can hit a decrypt path, and to wire up
// Sentry SDK pointing at our self-hosted GlitchTip instance.
//
// Inlines the ENCRYPTION_KEY check rather than importing from
// lib/security/crypto — that module imports node:crypto, which webpack
// won't resolve under the edge-runtime bundle. Validation logic is
// trivial, duplicating it here keeps the boot path zero-cost.
//
// OpenTelemetry is registered for trace context only: Next opens one root
// span per request and the logger reads its trace id. No exporter is set, so
// nothing leaves the process. Sentry must not set up its own provider on top
// (see lib/sentry/trace-options.ts), or two providers would fight.
//
// Sentry init is skipped if SENTRY_DSN is unset.

import { beforeSend } from "./lib/sentry/before-send";
import { isInsecureAppUrl } from "./lib/insecure-app-url";
import { sentryInitOptions } from "./lib/sentry";

export async function register() {
  if (process.env.NEXT_RUNTIME === "nodejs") {
    const key = process.env.ENCRYPTION_KEY;
    if (!key) {
      throw new Error("ENCRYPTION_KEY environment variable is required");
    }
    if (!/^[0-9a-f]{64}$/i.test(key)) {
      throw new Error("ENCRYPTION_KEY must be a 32-byte hex string (64 chars)");
    }

    // Exits on a bad allowlist or an override that is not listed. Dynamic
    // import keeps node:dns out of the edge bundle.
    const { checkOutboundConfigOrExit } = await import("./lib/net-safety");
    checkOutboundConfigOrExit();

    // A bad price list or budget stops the server here, not on the first AI call.
    const { assertAiUsageConfig } = await import("./lib/ai-usage");
    const { getDeploymentAiModels } = await import("./lib/ai/features");
    assertAiUsageConfig(getDeploymentAiModels());
    const { checkDeploymentBaseUrl } =
      await import("./lib/ai/deployment-check");
    checkDeploymentBaseUrl();

    const appUrl = process.env.APP_URL || process.env.NEXT_PUBLIC_APP_URL;
    if (isInsecureAppUrl(appUrl)) {
      console.warn(
        `[security] OpenTab is configured for ${appUrl}: plain HTTP on a ` +
          "non-localhost host. Passwords, session cookies and tax-authority " +
          "keys cross the network unencrypted. Serve OpenTab over HTTPS " +
          "through a reverse proxy (see docs/self-hosting.md).",
      );
    }

    // Dynamic import keeps the OpenTelemetry SDK out of the edge bundle.
    // `spanProcessors: []` also drops the default Vercel and env-driven
    // OTLP exporters.
    const { registerOTel } = await import("@vercel/otel");
    registerOTel({ serviceName: "opentab-web", spanProcessors: [] });

    // The trace id comes from the middleware only: drop the caller's trace
    // headers before Sentry or Next read them.
    const { stripInboundTraceHeaders } =
      await import("./lib/logging/inbound-trace");
    stripInboundTraceHeaders();

    if (process.env.DEMO_SAMPLE_DATA_ENABLED === "true") {
      console.info(
        '[demo] DEMO_SAMPLE_DATA_ENABLED=true — "Try the demo" card will ' +
          "appear on /login and auto-provision demo@opentab.dev on first click",
      );
      try {
        const { checkDemoAddress } = await import("./lib/demo");
        const { auth } = await import("./lib/auth-server");
        if ((await checkDemoAddress(await auth.$context)) === "taken") {
          console.warn(
            "[demo] demo@opentab.dev belongs to a real account: the demo " +
              "cannot be used while that is so",
          );
        }
      } catch (error) {
        console.error("[demo] could not check the demo address", error);
      }
    } else {
      // A cookie or token of the demo account from an earlier run ends here.
      try {
        const { closeDemoAccount } = await import("./lib/demo");
        const { auth } = await import("./lib/auth-server");
        await closeDemoAccount(await auth.$context);
      } catch (error) {
        console.error(
          "[demo] could not end the demo account's sessions",
          error,
        );
      }
    }
  }

  if (!process.env.SENTRY_DSN) return;

  if (process.env.NEXT_RUNTIME === "nodejs") {
    const Sentry = await import("@sentry/nextjs");
    // Init after stripInboundTraceHeaders() above: Sentry reads request
    // headers through the same hook.
    const { withTraceTag } = await import("./lib/sentry/trace-tag");
    Sentry.init({
      ...sentryInitOptions("nodejs"),
      beforeSend: (event, hint) => beforeSend(withTraceTag(event), hint),
    });
    // Next's SIGTERM handler drains requests, then exits; hold that exit for the flush.
    const { flushOnShutdown } = await import("./lib/logging");
    flushOnShutdown();
  }

  if (process.env.NEXT_RUNTIME === "edge") {
    const Sentry = await import("@sentry/nextjs");
    Sentry.init(sentryInitOptions("edge"));
  }
}
