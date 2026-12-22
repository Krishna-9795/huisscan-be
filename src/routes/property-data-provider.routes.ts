import { FastifyInstance } from "fastify";

import { getLastSaleReportData } from "../controllers/last-sale-report-data.controller";
import { getGoogleStreetViewMetadata } from "../controllers/google-street-view.controller";
import { getPropertyDataProviderStatus } from "../controllers/property-data-provider.controller";
import { getPropertyReportEligibility } from "../controllers/property-report-eligibility.controller";

export default async function propertyDataProviderRoutes(app: FastifyInstance) {
  app.get("/status", getPropertyDataProviderStatus);
  app.get("/report-eligibility", getPropertyReportEligibility);
  app.get("/google-street-view", getGoogleStreetViewMetadata);
  app.get("/last-sale", getLastSaleReportData);
}
