import { FastifyReply, FastifyRequest } from "fastify";

import { successResponse } from "../helpers/response";
import { PropertyDataProviderService } from "../services/property-data-provider.service";

/** Safe, key-free integration status for the customer frontend and admin. */
export async function getPropertyDataProviderStatus(
  _request: FastifyRequest,
  reply: FastifyReply,
) {
  const providerService = new PropertyDataProviderService();
  return reply.send(
    successResponse(
      providerService.getReadiness(),
      "Property-data provider status loaded",
    ),
  );
}
