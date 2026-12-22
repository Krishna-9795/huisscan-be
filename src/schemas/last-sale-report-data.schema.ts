import { z } from "zod";

export const lastSaleReportDataQuerySchema = z.object({
  postalCode: z
    .string()
    .trim()
    .regex(/^\d{4}\s?[A-Z]{2}$/i, "postalCode must be a Dutch postcode")
    .transform((value) => value.replace(/\s/g, "").toUpperCase()),
  houseNumber: z.string().trim().regex(/^\d+$/, "houseNumber must contain digits only"),
  houseLetter: z.string().trim().max(8).optional(),
  houseNumberExtension: z.string().trim().max(32).optional(),
  municipality: z.string().trim().max(128).optional(),
});

export type LastSaleReportDataQuery = z.infer<typeof lastSaleReportDataQuerySchema>;
