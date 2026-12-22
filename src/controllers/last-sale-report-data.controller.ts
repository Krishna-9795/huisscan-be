import { FastifyReply, FastifyRequest } from "fastify";

import { env } from "../config/env";
import { successResponse } from "../helpers/response";
import { lastSaleReportDataQuerySchema } from "../schemas/last-sale-report-data.schema";
import { LastSaleReportDataService } from "../services/last-sale-report-data.service";

export async function getLastSaleReportData(
  request: FastifyRequest,
  reply: FastifyReply,
) {
  if (env.PROPERTY_DATA_INTERNAL_TOKEN) {
    const token = request.headers["x-huisvalue-internal-token"];
    if (token !== env.PROPERTY_DATA_INTERNAL_TOKEN) {
      throw request.server.httpErrors.unauthorized("Internal property-data token is required.");
    }
  }

  const lookup = lastSaleReportDataQuerySchema.parse(request.query);
  const reportData = await new LastSaleReportDataService(request.server.prisma).getReportData(lookup);
  return reply.send(successResponse(reportData, "Last sale report data loaded"));
}
