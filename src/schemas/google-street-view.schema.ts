import { z } from "zod";

export const googleStreetViewQuerySchema = z.object({
  bagVboId: z.string().trim().min(1).max(32),
  latitude: z.coerce.number().finite().min(50).max(54),
  longitude: z.coerce.number().finite().min(3).max(8),
});

export type GoogleStreetViewQuery = z.infer<typeof googleStreetViewQuerySchema>;
