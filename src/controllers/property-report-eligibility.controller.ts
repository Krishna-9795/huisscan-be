import { FastifyReply, FastifyRequest } from "fastify";

import { env } from "../config/env";
import { successResponse } from "../helpers/response";
import { propertyReportEligibilityQuerySchema } from "../schemas/property-report-eligibility.schema";
import { PdokPropertyEligibilityService } from "../services/pdok-property-eligibility.service";

export async function getPropertyReportEligibility(
  request: FastifyRequest,
  reply: FastifyReply,
) {
  if (env.PROPERTY_DATA_INTERNAL_TOKEN) {
    const token = request.headers["x-huisvalue-internal-token"];
    if (token !== env.PROPERTY_DATA_INTERNAL_TOKEN) {
      throw request.server.httpErrors.unauthorized("Internal property-data token is required.");
    }
  }

  const { locationId } = propertyReportEligibilityQuerySchema.parse(request.query);
  const eligibility = await new PdokPropertyEligibilityService(request.server.prisma).check(locationId);
  return reply.send(successResponse(eligibility, "Property report eligibility loaded"));
}
