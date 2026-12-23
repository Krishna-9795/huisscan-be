import { FastifyReply, FastifyRequest } from "fastify";

import { env } from "../config/env";
import { successResponse } from "../helpers/response";
import { googleStreetViewQuerySchema } from "../schemas/google-street-view.schema";
import { GoogleStreetViewService, withStreetViewEmbedUrl } from "../services/google-street-view.service";

export async function getGoogleStreetViewMetadata(request: FastifyRequest, reply: FastifyReply) {
  if (env.PROPERTY_DATA_INTERNAL_TOKEN) {
    const token = request.headers["x-huisvalue-internal-token"];
    if (token !== env.PROPERTY_DATA_INTERNAL_TOKEN) {
      throw request.server.httpErrors.unauthorized("Internal property-data token is required.");
    }
  }
  const query = googleStreetViewQuerySchema.parse(request.query);
  const result = await new GoogleStreetViewService(request.server.prisma).getMetadata(query);
  reply.header("Cache-Control", "private, no-store");
  return reply.send(successResponse(withStreetViewEmbedUrl(result, query), "Street View metadata loaded"));
}
