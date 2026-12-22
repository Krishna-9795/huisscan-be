import crypto from "node:crypto";

import {
  Prisma,
  PrismaClient,
  PropertyDataSource,
  PropertySourceCallStatus,
  PropertySourceCallType,
} from "@prisma/client";

export type PropertyReportEligibility = {
  eligible: boolean;
  reason: "eligible" | "not-residential" | "multiple-units" | "unverified" | "not-found";
  message: string;
};

type LocationDocument = {
  adresseerbaarobject_id?: unknown;
  nummeraanduiding_id?: unknown;
  weergavenaam?: unknown;
  straatnaam?: unknown;
  huisnummer?: unknown;
  huisletter?: unknown;
  huisnummertoevoeging?: unknown;
  postcode?: unknown;
  woonplaatsnaam?: unknown;
  gemeentenaam?: unknown;
  centroide_ll?: unknown;
  centroide_rd?: unknown;
};

type BagVboProperties = {
  identificatie?: unknown;
  gebruiksdoel?: unknown;
  oppervlakte?: unknown;
  bouwjaar?: unknown;
  status?: unknown;
  pandidentificatie?: unknown;
};

type BagFeature = { properties?: BagVboProperties };
type PlotFeature = {
  properties?: { kadastrale_grootte_waarde?: unknown };
  geometry?: { type?: unknown; coordinates?: unknown };
};

const LOCATIESERVER_LOOKUP_URL =
  "https://api.pdok.nl/bzk/locatieserver/search/v3_1/lookup";
const BAG_WFS_URL = "https://service.pdok.nl/lv/bag/wfs/v2_0";
const BRK_PARCEL_URL =
  "https://api.pdok.nl/kadaster/brk-kadastrale-kaart/ogc/v1/collections/perceel/items";
const CACHE_WINDOW_MS = 24 * 60 * 60 * 1000;
// Earlier cached decisions may predate exact BAG VBO-ID validation or the
// mixed-use / not-yet-built BAG eligibility rules.
const ELIGIBILITY_RULE_VERSION = 3;

/**
 * Free PDOK/BAG gate for HuisValue reports. A BAG verblijfsobject is eligible
 * when one of its declared usage purposes is woonfunctie. This intentionally
 * permits a residential unit in a mixed-use building. A building's unit count
 * does not reliably distinguish an apartment from a residential house, so it
 * must not be used to reject a verified home.
 */
export class PdokPropertyEligibilityService {
  constructor(private readonly prisma: PrismaClient) {}

  async check(locationId: string): Promise<PropertyReportEligibility> {
    const location = await this.lookupLocation(locationId);
    const bagVboId = asString(location?.adresseerbaarobject_id);

    if (!location || !bagVboId) {
      return unsupported("not-found", "We could not verify this address as a residential house.");
    }

    const cached = await this.findFreshCachedResult(bagVboId);
    if (cached) return cached;

    const vbo = await this.fetchVbo(location, bagVboId);
    const vboProperties = vbo?.properties;
    const pandId = asString(vboProperties?.pandidentificatie);
    const usagePurposes = splitUsage(asString(vboProperties?.gebruiksdoel));
    const bagStatus = normalizeBagText(asString(vboProperties?.status));

    if (!vboProperties || !pandId || usagePurposes.length === 0) {
      return unsupported("unverified", "We could not safely verify this property type. Please try another address.");
    }

    const isNotYetBuilt = bagStatus === "verblijfsobject gevormd";
    const eligible = !isNotYetBuilt && usagePurposes.includes("woonfunctie");
    const result: PropertyReportEligibility = isNotYetBuilt
      ? unsupported(
          "unverified",
          "This address is a BAG building unit that has not been built yet and is not ready for a property report.",
        )
      : eligible
      ? {
          eligible: true,
          reason: "eligible",
          message: "This address is a verified residential property.",
        }
      : unsupported("not-residential", "HuisValue reports are currently available only for residential properties.");

    // BAG supplies the living area, while the free BRK cadastral layer
    // supplies the plot area. They remain separate stored property facts.
    const plotAreaM2 = await this.fetchPlotArea(location);
    await this.archive({ locationId, location, vboProperties, pandId, plotAreaM2, result });
    return result;
  }

  private async lookupLocation(locationId: string): Promise<LocationDocument | null> {
    const url = new URL(LOCATIESERVER_LOOKUP_URL);
    url.searchParams.set("id", locationId);
    url.searchParams.set("fl", "*");
    const response = await fetch(url, { headers: { accept: "application/json" } });
    if (!response.ok) return null;
    const payload = (await response.json()) as { response?: { docs?: LocationDocument[] } };
    return payload.response?.docs?.[0] ?? null;
  }

  private async fetchVbo(
    location: LocationDocument,
    bagVboId: string,
  ): Promise<BagFeature | null> {
    const rdPoint = parseRdPoint(asString(location.centroide_rd));
    if (!rdPoint) return null;

    const url = new URL(BAG_WFS_URL);
    url.searchParams.set("service", "WFS");
    url.searchParams.set("version", "2.0.0");
    url.searchParams.set("request", "GetFeature");
    // WFS 2.0 expects `typeNames`. With the old WFS 1.1 `typeName` spelling,
    // PDOK could ignore the CQL filter and return an unrelated first feature.
    url.searchParams.set("typeNames", "bag:verblijfsobject");
    url.searchParams.set("outputFormat", "json");
    url.searchParams.set("count", "20");
    // PDOK's BAG WFS ignores CQL_FILTER for this layer. Limit the request to
    // the exact BAG map point instead, then validate the VBO ID locally.
    url.searchParams.set(
      "bbox",
      `${rdPoint.x - 2},${rdPoint.y - 2},${rdPoint.x + 2},${rdPoint.y + 2},EPSG:28992`,
    );
    const response = await fetch(url, { headers: { accept: "application/json" } });
    if (!response.ok) return null;
    const payload = (await response.json()) as { features?: BagFeature[] };
    return (
      payload.features?.find(
        (feature) => asString(feature.properties?.identificatie) === bagVboId,
      ) ?? null
    );
  }

  private async fetchPlotArea(location: LocationDocument): Promise<number | null> {
    const point = parsePoint(asString(location.centroide_ll));
    if (!point) return null;

    const url = new URL(BRK_PARCEL_URL);
    const buffer = 0.0001;
    url.searchParams.set(
      "bbox",
      `${point.longitude - buffer},${point.latitude - buffer},${point.longitude + buffer},${point.latitude + buffer}`,
    );
    url.searchParams.set("limit", "20");
    url.searchParams.set("f", "json");

    const response = await fetch(url, { headers: { accept: "application/geo+json" } });
    if (!response.ok) return null;
    const payload = (await response.json()) as { features?: PlotFeature[] };
    const parcel = payload.features?.find((feature) => pointInGeometry(point, feature.geometry));
    return integer(parcel?.properties?.kadastrale_grootte_waarde);
  }

  private async findFreshCachedResult(bagVboId: string): Promise<PropertyReportEligibility | null> {
    const latest = await this.prisma.propertySourceCall.findFirst({
      where: {
        source: PropertyDataSource.PDOK,
        sourceProduct: "bag-report-eligibility",
        status: PropertySourceCallStatus.SUCCESS,
        property: { bagVboId },
        requestedAt: { gte: new Date(Date.now() - CACHE_WINDOW_MS) },
      },
      orderBy: { requestedAt: "desc" },
      include: {
        sourceSnapshot: true,
        property: { select: { currentFact: { select: { plotAreaM2: true } } } },
      },
    });
    const normalized = latest?.sourceSnapshot?.normalizedPayload as
      | (Partial<PropertyReportEligibility> & { eligibilityRuleVersion?: unknown })
      | null;
    if (!normalized || typeof normalized.eligible !== "boolean" || typeof normalized.reason !== "string" || typeof normalized.message !== "string") {
      return null;
    }
    // Re-evaluate cache entries written before the exact BAG VBO lookup. An
    // older broad map query could have associated a neighbouring unit's usage
    // purpose with this address and incorrectly rejected a valid residence.
    if (normalized.eligibilityRuleVersion !== ELIGIBILITY_RULE_VERSION) return null;
    // Refresh legacy BAG-only cache entries once so the report gains the
    // separately sourced cadastral plot area.
    if (latest?.property.currentFact?.plotAreaM2 == null) return null;
    return normalized as PropertyReportEligibility;
  }

  private async archive(input: {
    locationId: string;
    location: LocationDocument;
    vboProperties: BagVboProperties;
    pandId: string;
    plotAreaM2: number | null;
    result: PropertyReportEligibility;
  }) {
    const bagVboId = asString(input.vboProperties.identificatie) || asString(input.location.adresseerbaarobject_id);
    const postcode = asString(input.location.postcode).replace(/\s/g, "").toUpperCase();
    const houseNumber = asString(input.location.huisnummer);
    const houseLetter = asString(input.location.huisletter) || null;
    const houseNumberAddition = asString(input.location.huisnummertoevoeging) || null;
    const displayAddress = asString(input.location.weergavenaam) || [asString(input.location.straatnaam), houseNumber].filter(Boolean).join(" ");
    const coordinates = parsePoint(asString(input.location.centroide_ll));
    const rawPayload = { location: input.location, vbo: input.vboProperties, plotAreaM2: input.plotAreaM2 };
    const normalizedPayload = {
      ...input.result,
      eligibilityRuleVersion: ELIGIBILITY_RULE_VERSION,
      bagVboId,
      bagPandId: input.pandId,
      plotAreaM2: input.plotAreaM2,
    };
    const now = new Date();
    const normalizedHash = hash(normalizedPayload);

    await this.prisma.$transaction(async (tx) => {
      const existing = await tx.property.findFirst({
        where: {
          OR: [
            { bagVboId },
            { postcode, houseNumber, houseLetter, houseNumberAddition },
          ],
        },
      });
      const property = existing
        ? await tx.property.update({
            where: { id: existing.id },
            data: {
              displayAddress: displayAddress || existing.displayAddress,
              bagVboId,
              bagPandId: input.pandId,
              street: asString(input.location.straatnaam) || existing.street,
              postcode: postcode || existing.postcode,
              houseNumber: houseNumber || existing.houseNumber,
              houseLetter,
              houseNumberAddition,
              city: asString(input.location.woonplaatsnaam) || existing.city,
              municipality: asString(input.location.gemeentenaam) || existing.municipality,
              latitude: coordinates?.latitude,
              longitude: coordinates?.longitude,
            },
          })
        : await tx.property.create({
            data: {
              addressKey: `bag-${bagVboId}`.toLowerCase(),
              displayAddress,
              street: asString(input.location.straatnaam) || null,
              houseNumber: houseNumber || null,
              houseLetter,
              houseNumberAddition,
              postcode: postcode || null,
              city: asString(input.location.woonplaatsnaam) || null,
              municipality: asString(input.location.gemeentenaam) || null,
              bagVboId,
              bagPandId: input.pandId,
              latitude: coordinates?.latitude,
              longitude: coordinates?.longitude,
            },
          });
      const sourceCall = await tx.propertySourceCall.create({
        data: {
          propertyId: property.id,
          source: PropertyDataSource.PDOK,
          sourceProduct: "bag-report-eligibility",
          callType: PropertySourceCallType.LIVE_FREE,
          status: PropertySourceCallStatus.SUCCESS,
          costCents: 0,
          completedAt: now,
          requestPayload: json({ locationId: input.locationId }),
          requestHash: hash({ locationId: input.locationId }),
          responseHash: hash(rawPayload),
          metadata: json({ cacheWindowHours: 24 }),
        },
      });
      await tx.propertySourceSnapshot.create({
        data: {
          propertyId: property.id,
          sourceCallId: sourceCall.id,
          source: PropertyDataSource.PDOK,
          sourceProduct: "bag-report-eligibility",
          rawPayload: json(rawPayload),
          normalizedPayload: json(normalizedPayload),
          responseHash: hash(rawPayload),
          normalizedHash,
        },
      });
      await tx.propertyFactSnapshot.create({
        data: {
          propertyId: property.id,
          sourceCallId: sourceCall.id,
          livingAreaM2: integer(input.vboProperties.oppervlakte),
          plotAreaM2: input.plotAreaM2,
          buildYear: integer(input.vboProperties.bouwjaar),
          propertyType: input.result.eligible ? "HOUSE" : input.result.reason,
          usagePurpose: asString(input.vboProperties.gebruiksdoel) || null,
          bagVboStatus: asString(input.vboProperties.status) || null,
          normalizedHash,
        },
      });
      await tx.propertyCurrentFact.upsert({
        where: { propertyId: property.id },
        update: {
          lastSourceCallId: sourceCall.id,
          livingAreaM2: integer(input.vboProperties.oppervlakte),
          plotAreaM2: input.plotAreaM2,
          buildYear: integer(input.vboProperties.bouwjaar),
          propertyType: input.result.eligible ? "HOUSE" : input.result.reason,
          usagePurpose: asString(input.vboProperties.gebruiksdoel) || null,
          dataHash: normalizedHash,
          lastRefreshedAt: now,
        },
        create: {
          propertyId: property.id,
          lastSourceCallId: sourceCall.id,
          livingAreaM2: integer(input.vboProperties.oppervlakte),
          plotAreaM2: input.plotAreaM2,
          buildYear: integer(input.vboProperties.bouwjaar),
          propertyType: input.result.eligible ? "HOUSE" : input.result.reason,
          usagePurpose: asString(input.vboProperties.gebruiksdoel) || null,
          dataHash: normalizedHash,
          lastRefreshedAt: now,
        },
      });
    });
  }
}

function unsupported(reason: Exclude<PropertyReportEligibility["reason"], "eligible">, message: string): PropertyReportEligibility {
  return { eligible: false, reason, message };
}

function asString(value: unknown) {
  return typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
}

function pointInGeometry(
  point: { latitude: number; longitude: number },
  geometry: PlotFeature["geometry"],
) {
  if (!geometry || !Array.isArray(geometry.coordinates)) return false;
  const polygons =
    geometry.type === "Polygon"
      ? [geometry.coordinates]
      : geometry.type === "MultiPolygon"
        ? geometry.coordinates
        : [];

  return polygons.some((polygon) => {
    const ring = Array.isArray(polygon) ? polygon[0] : null;
    return Array.isArray(ring) && pointInRing(point.longitude, point.latitude, ring);
  });
}

function pointInRing(longitude: number, latitude: number, ring: unknown[]) {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const current = ring[i];
    const previous = ring[j];
    if (!Array.isArray(current) || !Array.isArray(previous)) continue;
    const [currentLongitude, currentLatitude] = current;
    const [previousLongitude, previousLatitude] = previous;
    if (
      typeof currentLongitude !== "number" ||
      typeof currentLatitude !== "number" ||
      typeof previousLongitude !== "number" ||
      typeof previousLatitude !== "number"
    ) continue;
    const intersects =
      currentLatitude > latitude !== previousLatitude > latitude &&
      longitude <
        ((previousLongitude - currentLongitude) * (latitude - currentLatitude)) /
          (previousLatitude - currentLatitude) +
          currentLongitude;
    if (intersects) inside = !inside;
  }
  return inside;
}

function splitUsage(value: string) {
  return value.split(",").map(normalizeBagText).filter(Boolean);
}

function normalizeBagText(value: string) {
  return value.trim().toLocaleLowerCase("nl-NL").replace(/\s+/g, " ");
}

function parsePoint(value: string) {
  const match = value.match(/POINT\s*\(\s*(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s*\)/i);
  if (!match) return null;
  const longitude = Number(match[1]);
  const latitude = Number(match[2]);
  return Number.isFinite(latitude) && Number.isFinite(longitude) ? { latitude, longitude } : null;
}

function parseRdPoint(value: string) {
  const match = value.match(/POINT\s*\(\s*(-?\d+(?:\.\d+)?)\s+(-?\d+(?:\.\d+)?)\s*\)/i);
  if (!match) return null;
  const x = Number(match[1]);
  const y = Number(match[2]);
  return Number.isFinite(x) && Number.isFinite(y) ? { x, y } : null;
}

function integer(value: unknown) {
  const parsed = typeof value === "number" ? value : Number(value);
  return Number.isFinite(parsed) ? Math.round(parsed) : null;
}

function hash(value: unknown) {
  return crypto.createHash("sha256").update(JSON.stringify(value)).digest("hex");
}

function json(value: unknown): Prisma.InputJsonValue {
  return JSON.parse(JSON.stringify(value ?? null)) as Prisma.InputJsonValue;
}
