/**
 * Minimal HTTP helpers: strict JSON body parsing with size caps, and
 * field-allowlist validation so the API can never be coaxed into storing
 * fields it does not understand (e.g. asserted credentials, tokens, secrets).
 */

export function json(data: unknown, status = 200, headers?: Record<string, string>): Response {
  const merged = new Headers({ "Content-Type": "application/json; charset=utf-8" });
  if (headers) {
    for (const [key, value] of Object.entries(headers)) merged.set(key, value);
  }
  return new Response(JSON.stringify(data), { status, headers: merged });
}

export function jsonError(
  status: number,
  error: string,
  extra?: Record<string, unknown>,
  headers?: Record<string, string>,
): Response {
  return json({ error, ...extra }, status, headers);
}

/**
 * Read and parse a JSON object body, enforcing a byte cap.
 * Rejects non-JSON, non-objects, arrays, and oversized payloads.
 */
export async function readJsonObject(
  request: Request,
  maxBytes: number,
): Promise<{ ok: true; value: Record<string, unknown> } | { ok: false; response: Response }> {
  const declared = Number(request.headers.get("Content-Length") ?? "0");
  if (Number.isFinite(declared) && declared > maxBytes) {
    return { ok: false, response: jsonError(413, "payload_too_large") };
  }
  const text = await request.text();
  if (text.length > maxBytes) {
    return { ok: false, response: jsonError(413, "payload_too_large") };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, response: jsonError(400, "invalid_json") };
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    return { ok: false, response: jsonError(400, "expected_json_object") };
  }
  return { ok: true, value: parsed as Record<string, unknown> };
}

export type FieldType = "string" | "boolean" | "number" | "nullableString";

export type TypedFieldValue<F extends FieldType> = F extends "string"
  ? string
  : F extends "number"
    ? number
    : F extends "boolean"
      ? boolean
      : string | null;

export type TypedFieldValues<S extends Record<string, FieldType>> = {
  [K in keyof S]: TypedFieldValue<S[K]>;
};

function fieldError(key: string): Response {
  return jsonError(400, "missing_or_invalid_field", { field: key });
}

function checkFieldType(value: unknown, kind: FieldType, key: string): Response | null {
  switch (kind) {
    case "string":
      return typeof value !== "string" || value.length === 0 ? fieldError(key) : null;
    case "boolean":
      return typeof value !== "boolean" ? fieldError(key) : null;
    case "number":
      return typeof value !== "number" || !Number.isSafeInteger(value) ? fieldError(key) : null;
    case "nullableString":
      return value !== null && typeof value !== "string" ? fieldError(key) : null;
  }
}

/**
 * Validate that `body` contains exactly the allowed fields with the expected
 * primitive types, and return them strongly typed. `spec` fields are
 * required; `optional` fields are type-checked only when present. Unknown
 * fields are rejected outright: the control plane has a fixed vocabulary by
 * design.
 */
export function strictFields<S extends Record<string, FieldType>, O extends Record<string, FieldType> = Record<never, never>>(
  body: Record<string, unknown>,
  spec: S,
  optional: O = {} as O,
): { ok: true; value: TypedFieldValues<S> & Partial<TypedFieldValues<O>> } | { ok: false; response: Response } {
  for (const key of Object.keys(body)) {
    if (!(key in spec) && !(key in optional)) {
      return { ok: false, response: jsonError(400, "unexpected_field", { field: key }) };
    }
  }
  for (const [key, kind] of Object.entries(spec) as Array<[string, FieldType]>) {
    const error = checkFieldType(body[key], kind, key);
    if (error) return { ok: false, response: error };
  }
  for (const [key, kind] of Object.entries(optional) as Array<[string, FieldType]>) {
    if (key in body) {
      const error = checkFieldType(body[key], kind, key);
      if (error) return { ok: false, response: error };
    }
  }
  return { ok: true, value: body as unknown as TypedFieldValues<S> & Partial<TypedFieldValues<O>> };
}

/** Opaque machine identifiers: safe for R2 key paths, SQL, tags, and logs. */
export function isOpaqueId(value: string, max = 64): boolean {
  return value.length > 0 && value.length <= max && /^[A-Za-z0-9_-]+$/.test(value);
}

/** SHA-256 hex digests used by the audit hash chain. */
export function isSha256Hex(value: string): boolean {
  return /^[0-9a-f]{64}$/i.test(value);
}

/** Coarse decision labels only — never free text. */
export function isDecisionLabel(value: string): boolean {
  return /^[A-Za-z0-9_]{1,32}$/.test(value);
}

/**
 * Single-component filenames: bounded length, no separators, no control
 * bytes, never `.` or `..`. Transfer offers relay this name to the
 * receiving host, so it must never be able to smuggle a path.
 */
export function isPlainFilename(value: string, max = 256): boolean {
  return (
    value.length > 0 &&
    value.length <= max &&
    value !== "." &&
    value !== ".." &&
    !/[\u0000-\u001f\u007f]/.test(value) &&
    !value.includes("/") &&
    !value.includes("\\")
  );
}
