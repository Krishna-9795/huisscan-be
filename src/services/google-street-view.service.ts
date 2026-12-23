import crypto from "node:crypto";

import {
  Prisma,
  PrismaClient,
  PropertyDataSource,
  PropertySourceCallStatus,
  PropertySourceCallType,
} from "@prisma/client";

import type { GoogleStreetViewQuery } from "../schemas/google-street-view.schema";

export type StreetViewMetadata = {
  configured: boolean;
  available: boolean;
  panoramaId: string | null;
  latitude: number | null;
  longitude: number | null;
  capturedAt: string | null;
  status: string | null;
};

const SOURCE_PRODUCT = "google-street-view-metadata";

/**
 * Stores only metadata and the panorama ID. Google permits panorama IDs to be
 * stored; Street View images and Place-photo URLs are intentionally never
 * persisted or proxied through our cache.
 */
export class GoogleStreetViewService {
  constructor(private readonly prisma: PrismaClient) {}

  async getMetadata(input: GoogleStreetViewQuery): Promise<StreetViewMetadata> {
    const apiKey = process.env.GOOGLE_MAPS_API_KEY?.trim();
    if (!apiKey) return unavailable(false, null);

    const property = await this.prisma.property.findUnique({ where: { bagVboId: input.bagVboId } });
    if (!property) return unavailable(true, "PROPERTY_NOT_ARCHIVED");

    const cached = await this.prisma.propertySourceCall.findFirst({
      where: {
        propertyId: property.id,
        source: PropertyDataSource.OTHER,
        sourceProduct: SOURCE_PRODUCT,
        status: PropertySourceCallStatus.SUCCESS,
      },
      orderBy: { requestedAt: "desc" },
      include: { sourceSnapshot: true },
    });
    const normalized = cached?.sourceSnapshot?.normalizedPayload as Partial<StreetViewMetadata> | null;
    if (isMetadata(normalized)) return normalized;

    const url = new URL("https://maps.googleapis.com/maps/api/streetview/metadata");
    url.searchParams.set("location", `${input.latitude},${input.longitude}`);
    url.searchParams.set("radius", "500");
    url.searchParams.set("source", "outdoor");
    url.searchParams.set("key", apiKey);

    let raw: unknown = null;
    let metadata: StreetViewMetadata;
    try {
      const response = await fetch(url, { headers: { accept: "application/json" }, signal: AbortSignal.timeout(10_000) });
      raw = await response.json().catch(() => null);
      metadata = normalize(raw, response.ok);
    } catch {
      metadata = unavailable(true, "REQUEST_FAILED");
    }

    // A panorama ID is explicitly exempt from Google's cache restriction. Do
    // not persist unavailable responses, raw imagery metadata, image URLs or
    // Place-photo data.
    if (metadata.panoramaId) {
      await this.archive(property.id, input, metadata);
    }
    return metadata;
  }

  private async archive(
    propertyId: number,
    input: GoogleStreetViewQuery,
    metadata: StreetViewMetadata,
  ) {
    const now = new Date();
    const request = { bagVboId: input.bagVboId, latitude: input.latitude, longitude: input.longitude };
    const storedMetadata: StreetViewMetadata = {
      configured: true,
      available: true,
      panoramaId: metadata.panoramaId,
      latitude: null,
      longitude: null,
      capturedAt: null,
      status: "OK",
    };
    const storedPayload = { panoramaId: metadata.panoramaId };
    const rawHash = hash(storedPayload);
    const normalizedHash = hash(storedMetadata);
    await this.prisma.$transaction(async (tx) => {
      const call = await tx.propertySourceCall.create({
        data: {
          propertyId,
          source: PropertyDataSource.OTHER,
          sourceProduct: SOURCE_PRODUCT,
          callType: PropertySourceCallType.LIVE_FREE,
          status: PropertySourceCallStatus.SUCCESS,
          costCents: 0,
          completedAt: now,
          requestPayload: json(request),
          requestHash: hash(request),
          responseHash: rawHash,
          metadata: json({ stores: "panorama-id-only" }),
        },
      });
      await tx.propertySourceSnapshot.create({
        data: {
          propertyId,
          sourceCallId: call.id,
          source: PropertyDataSource.OTHER,
          sourceProduct: SOURCE_PRODUCT,
          rawPayload: json(storedPayload),
          normalizedPayload: json(storedMetadata),
          responseHash: rawHash,
          normalizedHash,
        },
      });
    });
  }
}

/** Build at response time, never store a credential-bearing URL in snapshots. */
export function withStreetViewEmbedUrl(metadata: StreetViewMetadata, input: GoogleStreetViewQuery) {
  const apiKey = process.env.GOOGLE_MAPS_API_KEY?.trim();
  let streetViewEmbedUrl: string | null = null;
  if (apiKey && metadata.configured && metadata.available) {
    const url = new URL("https://www.google.com/maps/embed/v1/streetview");
    url.searchParams.set("key", apiKey);
    if (metadata.panoramaId) url.searchParams.set("pano", metadata.panoramaId);
    // Location remains a fallback when Google's imagery refresh invalidates a
    // stored panorama ID. The Embed API does not support the metadata 'source'.
    url.searchParams.set("location", `${input.latitude},${input.longitude}`);
    url.searchParams.set("fov", "75");
    url.searchParams.set("pitch", "0");
    streetViewEmbedUrl = url.toString();
  }
  return { ...metadata, streetViewEmbedUrl };
}

function normalize(raw: unknown, requestSucceeded: boolean): StreetViewMetadata {
  const data = raw && typeof raw === "object" ? raw as Record<string, unknown> : {};
  const location = data.location && typeof data.location === "object"
    ? data.location as Record<string, unknown>
    : {};
  const status = string(data.status);
  return {
    configured: true,
    available: requestSucceeded && status === "OK" && Boolean(string(data.pano_id)),
    panoramaId: string(data.pano_id) || null,
    latitude: number(location.lat),
    longitude: number(location.lng),
    capturedAt: string(data.date) || null,
    status: status || (requestSucceeded ? null : "REQUEST_FAILED"),
  };
}

function unavailable(configured: boolean, status: string | null): StreetViewMetadata {
  return { configured, available: false, panoramaId: null, latitude: null, longitude: null, capturedAt: null, status };
}

function isMetadata(value: Partial<StreetViewMetadata> | null): value is StreetViewMetadata {
  return Boolean(value && typeof value.configured === "boolean" && typeof value.available === "boolean" && "panoramaId" in value);
}

function string(value: unknown) {
  return typeof value === "string" ? value.trim() : "";
}

function number(value: unknown) {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function hash(value: unknown) {
  return crypto.createHash("sha256").update(JSON.stringify(value ?? null)).digest("hex");
}

function json(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value ?? null)) as Prisma.InputJsonValue;
}
