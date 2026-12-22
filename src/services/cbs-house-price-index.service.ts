const CBS_ODATA_BASE = "https://opendata.cbs.nl/ODataFeed/OData";
const HOUSE_PRICE_INDEX_TABLE_ID = "85792ENG";
const HOUSE_PRICE_INDEX_FIELD = "PriceIndexPurchasePrices_1";

type RegionRow = { Key: string; Title: string };
type IndexRow = {
  Regions: string;
  Periods: string;
  PriceIndexPurchasePrices_1: number | null;
};

export type CbsHousePriceIndexEstimate = {
  salePeriod: string;
  saleIndex: number;
  currentPeriod: string;
  currentIndex: number;
  factor: number;
  indexedValue: number;
  growthPercentage: number;
  regionName: string;
  regionLevel: "municipality" | "province";
  sourceTitle: string;
  rawPayload: unknown;
};

const PROVINCE_CODES: Record<string, string> = {
  groningen: "PV20",
  friesland: "PV21",
  fryslan: "PV21",
  drenthe: "PV22",
  overijssel: "PV23",
  flevoland: "PV24",
  gelderland: "PV25",
  utrecht: "PV26",
  noordholland: "PV27",
  zuidholland: "PV28",
  zeeland: "PV29",
  noordbrabant: "PV30",
  limburg: "PV31",
};

/**
 * Server-only CBS calculation used by the Last Sale Report. It mirrors the
 * existing report formula: sale price × (latest regional index ÷ sale index).
 */
export class CbsHousePriceIndexService {
  async getEstimate(
    purchasePrice: number | null,
    saleDate: string | null,
    location: { municipality: string | null; province: string | null },
  ): Promise<CbsHousePriceIndexEstimate | null> {
    if (!purchasePrice || purchasePrice <= 0 || !saleDate) return null;
    const salePeriod = toAnnualPeriod(saleDate);
    if (!salePeriod) return null;

    const municipality = await this.resolveRegion(location.municipality, "GM");
    if (municipality) {
      const estimate = await this.estimateForRegion(
        purchasePrice,
        salePeriod,
        municipality.code,
        municipality.name,
        "municipality",
      );
      if (estimate) return estimate;
    }

    const province = await this.resolveProvince(location.province);
    return province
      ? this.estimateForRegion(
          purchasePrice,
          salePeriod,
          province.code,
          province.name,
          "province",
        )
      : null;
  }

  private async resolveProvince(name: string | null) {
    const normalized = normalize(name);
    const code = normalized ? PROVINCE_CODES[normalized] : undefined;
    return code ? { code, name: name as string } : this.resolveRegion(name, "PV");
  }

  private async resolveRegion(name: string | null, prefix: "GM" | "PV") {
    if (!name) return null;
    const url = new URL(`${CBS_ODATA_BASE}/${HOUSE_PRICE_INDEX_TABLE_ID}/Regions`);
    url.searchParams.set("$filter", `substringof('${escapeOData(name)}',Title)`);
    url.searchParams.set("$select", "Key,Title");
    const rows = await fetchCbsRows<RegionRow>(url.toString());
    const expected = normalize(name);
    const candidates = rows.filter((row) => row.Key?.trim().startsWith(prefix));
    const exact = candidates.find((row) => normalize(row.Title) === expected);
    const match = exact ?? candidates[0];
    return match ? { code: match.Key.trim(), name: match.Title } : null;
  }

  private async estimateForRegion(
    purchasePrice: number,
    salePeriod: string,
    regionCode: string,
    regionName: string,
    regionLevel: "municipality" | "province",
  ): Promise<CbsHousePriceIndexEstimate | null> {
    const url = new URL(`${CBS_ODATA_BASE}/${HOUSE_PRICE_INDEX_TABLE_ID}/TypedDataSet`);
    url.searchParams.set("$filter", `Regions eq '${escapeOData(regionCode.padEnd(6, " "))}'`);
    url.searchParams.set("$select", `Regions,Periods,${HOUSE_PRICE_INDEX_FIELD}`);
    const rows = (await fetchCbsRows<IndexRow>(url.toString()))
      .filter(
        (row) =>
          /^\d{4}JJ00$/.test(row.Periods) &&
          typeof row.PriceIndexPurchasePrices_1 === "number" &&
          row.PriceIndexPurchasePrices_1 > 0,
      )
      .sort((left, right) => left.Periods.localeCompare(right.Periods));
    const saleRow = rows.find((row) => row.Periods === salePeriod);
    const latestCompletedYear = new Date().getFullYear() - 1;
    const currentRow = rows.filter((row) => Number(row.Periods.slice(0, 4)) <= latestCompletedYear).at(-1);
    if (!saleRow?.PriceIndexPurchasePrices_1 || !currentRow?.PriceIndexPurchasePrices_1) {
      return null;
    }

    const factor = currentRow.PriceIndexPurchasePrices_1 / saleRow.PriceIndexPurchasePrices_1;
    return {
      salePeriod,
      saleIndex: saleRow.PriceIndexPurchasePrices_1,
      currentPeriod: currentRow.Periods,
      currentIndex: currentRow.PriceIndexPurchasePrices_1,
      factor,
      indexedValue: Math.round(purchasePrice * factor),
      growthPercentage: Math.round((factor - 1) * 1000) / 10,
      regionName,
      regionLevel,
      sourceTitle: "CBS existing own homes price index purchase prices by region",
      rawPayload: { regionCode, saleRow, currentRow },
    };
  }
}

async function fetchCbsRows<T>(url: string): Promise<T[]> {
  for (let attempt = 0; attempt < 3; attempt += 1) {
    try {
      const response = await fetch(url, {
        headers: { Accept: "application/json", "OData-Version": "3.0" },
        signal: AbortSignal.timeout(12_000),
      });
      if (response.ok) {
        const payload = (await response.json()) as { value?: T[]; d?: { results?: T[] } };
        return payload.value ?? payload.d?.results ?? [];
      }
      if (response.status < 500 && response.status !== 429) return [];
    } catch {
      // CBS is occasionally transiently unavailable; retry below.
    }
    await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** attempt));
  }
  return [];
}

function toAnnualPeriod(value: string): string | null {
  const match = value.match(/^(\d{4})/);
  return match ? `${match[1]}JJ00` : null;
}

function normalize(value: string | null): string {
  return (value ?? "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/[^a-z0-9]/gi, "")
    .toLowerCase();
}

function escapeOData(value: string): string {
  return value.replace(/'/g, "''");
}
