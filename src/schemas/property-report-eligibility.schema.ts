import { z } from "zod";

export const propertyReportEligibilityQuerySchema = z.object({
  locationId: z.string().trim().min(1).max(256),
});

export type PropertyReportEligibilityQuery = z.infer<
  typeof propertyReportEligibilityQuerySchema
>;
