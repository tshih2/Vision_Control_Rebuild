import "server-only";

import { randomUUID } from "crypto";
import type { GenerationProvider, ProviderPrediction } from "./provider";

/**
 * Local mock provider — development only.
 *
 * Lets the whole UI flow (submit → poll → result → download) be exercised
 * without a Replicate token. The "generated" image is simply the submitted
 * skeleton control image, which also makes it easy to verify that the
 * capture pipeline produced a sensible 512×512 skeleton PNG.
 *
 * State is held in process memory, which is fine for `next dev` but would
 * not survive serverless invocations — another reason the mock is refused
 * in production (see lib/server/config.ts).
 */

export const MOCK_ID_PREFIX = "mock_";

interface MockRecord {
  createdAt: number;
  controlImage: string;
}

// The dev server can instantiate this module more than once (separate route
// bundles, hot reload). Keep the store on globalThis so every instance sees
// the same records — otherwise the polling route can miss records created by
// the submit route and wrongly report "failed".
const globalStore = globalThis as unknown as {
  __vcMockRecords?: Map<string, MockRecord>;
};
const records: Map<string, MockRecord> = (globalStore.__vcMockRecords ??=
  new Map<string, MockRecord>());
const MAX_RECORDS = 20;

const PENDING_MS = 1500;
const PROCESSING_MS = 4500;

export const mockProvider: GenerationProvider = {
  async create(_prompt, controlImageDataUrl) {
    const id = `${MOCK_ID_PREFIX}${randomUUID()}`;
    records.set(id, { createdAt: Date.now(), controlImage: controlImageDataUrl });

    // Keep memory bounded.
    if (records.size > MAX_RECORDS) {
      const oldest = records.keys().next().value;
      if (oldest) records.delete(oldest);
    }
    return { id };
  },

  async get(id): Promise<ProviderPrediction> {
    const record = records.get(id);
    if (!record) {
      // Dev server restarted or record evicted.
      return { status: "failed" };
    }
    const elapsed = Date.now() - record.createdAt;
    if (elapsed < PENDING_MS) return { status: "pending" };
    if (elapsed < PROCESSING_MS) return { status: "processing" };
    return { status: "succeeded", imageUrl: record.controlImage };
  },
};
