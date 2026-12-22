import type {
  PaidMarketDataProvider,
  PaidMarketLookup,
  PaidMarketSnapshot,
} from "../../types/property-data-provider";
import { normalizeMatrixianHomevalue } from "./homevalue-normalizer";

/**
 * A transport-free Matrixian plugin.
 *
 * The eventual authenticated HTTP client is injected here rather than being
 * called by a report route. This keeps provider credentials, billing controls
 * and retries in one backend-only place.
 */
export type MatrixianHomevalueRequester = (
  input: PaidMarketLookup,
) => Promise<unknown>;

export class MatrixianProvider implements PaidMarketDataProvider {
  readonly name = "matrixian" as const;

  constructor(private readonly requestHomevalue: MatrixianHomevalueRequester) {}

  async getPaidMarketSnapshot(input: PaidMarketLookup): Promise<PaidMarketSnapshot> {
    const raw = await this.requestHomevalue(input);
    return normalizeMatrixianHomevalue(raw);
  }
}
