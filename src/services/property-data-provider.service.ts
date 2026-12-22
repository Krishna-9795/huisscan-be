import { env } from "../config/env";
import type { PropertyDataProviderReadiness } from "../types/property-data-provider";

/**
 * Central source-selection boundary for property data.
 *
 * This service deliberately does not perform a provider request yet. Matrixian
 * live calls must be added only after credentials, billing rules and retry
 * policy have been confirmed. Keeping that decision here prevents provider
 * details from leaking into report UI code.
 */
export class PropertyDataProviderService {
  getReadiness(): PropertyDataProviderReadiness {
    if (env.PROPERTY_DATA_PROVIDER === "kadaster") {
      return {
        provider: "kadaster",
        configured: true,
        liveCallsEnabled: env.KADASTER_LIVE_CALLS_ENABLED,
        readyForLiveCalls: env.KADASTER_LIVE_CALLS_ENABLED,
        paidMarketEndpoint: null,
        message: env.KADASTER_LIVE_CALLS_ENABLED
          ? "Kadaster is selected for legacy property-data calls."
          : "Kadaster is selected and remains cache-only.",
      };
    }

    const configured = Boolean(env.MATRIXIAN_API_KEY);
    const liveCallsEnabled = env.MATRIXIAN_LIVE_CALLS_ENABLED;
    const readyForLiveCalls = configured && liveCallsEnabled;

    return {
      provider: env.PROPERTY_DATA_PROVIDER,
      configured,
      liveCallsEnabled,
      readyForLiveCalls,
      paidMarketEndpoint:
        env.PROPERTY_DATA_PROVIDER === "matrixian" ? "homevalue" : null,
      message: readyForLiveCalls
        ? "Matrixian is configured for paid market calls."
        : !configured
          ? "Matrixian is selected but no API key is configured. Live calls remain disabled."
          : "Matrixian credentials are configured, but live calls are disabled.",
    };
  }
}
