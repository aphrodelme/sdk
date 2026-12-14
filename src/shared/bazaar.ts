/**
 * x402 Bazaar discovery metadata (the `bazaar` extension of x402 v2, the same shape `@x402/extensions`'
 * `declareDiscoveryExtension` produces). A server puts it in its 402 under `extensions`; a client echoes it in the payment
 * payload; a Bazaar-aware facilitator lists the resource at `GET <facilitator>/discovery/resources`.
 */

export type DiscoveryMethod = "GET" | "HEAD" | "DELETE" | "POST" | "PUT" | "PATCH";

export interface DiscoveryInfo {
  input: {
    type: "http";
    method: DiscoveryMethod;
    queryParams?: Record<string, unknown>;
    bodyType?: "json" | "form-data" | "text";
    body?: Record<string, unknown>;
  };
  output?: { type: "json"; example: unknown };
}

export interface BazaarExtension {
  info: DiscoveryInfo;
  schema: Record<string, unknown>;
}

/** One entry of a facilitator's discovery list (`DiscoveryResource` in `@x402/extensions`). */
export interface DiscoveryResource {
  resource: string;
  type: "http";
  x402Version: number;
  accepts: unknown[];
  lastUpdated: string;
  description?: string;
  mimeType?: string;
  serviceName?: string;
  tags?: string[];
  extensions?: Record<string, unknown>;
}

/** `GET <facilitator>/discovery/resources` */
export interface DiscoveryResourcesResponse {
  x402Version: number;
  items: DiscoveryResource[];
  pagination: { limit: number; offset: number; total: number };
}

/** `GET <facilitator>/discovery/search?query=...` */
export interface SearchDiscoveryResourcesResponse {
  x402Version: number;
  resources: DiscoveryResource[];
  partialResults?: boolean;
  pagination?: { limit: number; cursor: string | null } | null;
}

const BODY_METHODS = new Set<DiscoveryMethod>(["POST", "PUT", "PATCH"]);

/**
 * `{ bazaar: ... }` for a 402's `extensions`. `input` holds example query parameters (GET style) or an example body
 * (POST style, with `bodyType`); `output` an example response and, optionally, its JSON schema.
 */
export function declareDiscovery(config: {
  method: DiscoveryMethod;
  input?: Record<string, unknown>;
  bodyType?: "json" | "form-data" | "text";
  output?: { example: unknown; schema?: Record<string, unknown> };
}): { bazaar: BazaarExtension } {
  const body = BODY_METHODS.has(config.method);
  const input: DiscoveryInfo["input"] = body
    ? { type: "http", method: config.method, bodyType: config.bodyType ?? "json", body: config.input ?? {} }
    : { type: "http", method: config.method, queryParams: config.input ?? {} };
  const info: DiscoveryInfo = { input, ...(config.output ? { output: { type: "json" as const, example: config.output.example } } : {}) };
  const inputSchema: Record<string, unknown> = {
    type: "object",
    properties: {
      type: { type: "string", const: "http" },
      method: { type: "string", enum: body ? ["POST", "PUT", "PATCH"] : ["GET", "HEAD", "DELETE"] },
      ...(body ? { bodyType: { type: "string", enum: ["json", "form-data", "text"] }, body: { type: "object" } } : { queryParams: { type: "object" } }),
    },
    required: body ? ["type", "method", "bodyType", "body"] : ["type", "method"],
    additionalProperties: false,
  };
  const schema: Record<string, unknown> = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    type: "object",
    properties: {
      input: inputSchema,
      ...(config.output
        ? { output: { type: "object", properties: { type: { type: "string" }, example: { type: "object", ...(config.output.schema ?? {}) } }, required: ["type"] } }
        : {}),
    },
    required: ["input"],
  };
  return { bazaar: { info, schema } };
}
