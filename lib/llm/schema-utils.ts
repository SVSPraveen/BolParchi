import type { ZodType } from 'zod';
import type { GenerateJSONResult, LlmProvider } from '@/lib/llm/types';

type JsonRecord = Record<string, unknown>;

function isPlainObject(val: unknown): val is JsonRecord {
  return typeof val === 'object' && val !== null && !Array.isArray(val);
}

function schemaAllowsNull(node: JsonRecord): boolean {
  if (node.type === 'null') return true;
  if (Array.isArray(node.type) && node.type.includes('null')) return true;
  if (Array.isArray(node.anyOf)) {
    return node.anyOf.some((sub) => isPlainObject(sub) && schemaAllowsNull(sub));
  }
  if (Array.isArray(node.oneOf)) {
    return node.oneOf.some((sub) => isPlainObject(sub) && schemaAllowsNull(sub));
  }
  return false;
}

function makeNullableSchema(node: JsonRecord): JsonRecord {
  if (schemaAllowsNull(node)) return node;
  if (typeof node.type === 'string' && !node.enum && !node.properties && !node.items) {
    return { ...node, type: [node.type, 'null'] };
  }
  if (Array.isArray(node.anyOf)) {
    return { ...node, anyOf: [...node.anyOf, { type: 'null' }] };
  }
  return { anyOf: [node, { type: 'null' }] };
}

const OPENAI_STRIPPED_KEYWORDS = new Set([
  '$schema',
  'minimum',
  'maximum',
  'exclusiveMinimum',
  'exclusiveMaximum',
]);

export function toOpenAIStrictSchema(rawSchema: Record<string, unknown>): {
  schema: Record<string, unknown>;
  coercedNullablePaths: string[][];
} {
  const coercedNullablePaths: string[][] = [];

  const transform = (node: unknown, path: string[]): unknown => {
    if (Array.isArray(node)) {
      return node.map((item) => transform(item, path));
    }
    if (!isPlainObject(node)) {
      return node;
    }

    const out: JsonRecord = {};
    for (const [k, v] of Object.entries(node)) {
      if (OPENAI_STRIPPED_KEYWORDS.has(k)) continue;
      if (k === 'properties' && isPlainObject(v)) continue;
      if (k === 'items') {
        out.items = transform(v, [...path, '*']);
        continue;
      }
      if (k === 'anyOf' || k === 'oneOf' || k === 'allOf') {
        out[k] = Array.isArray(v) ? v.map((sub) => transform(sub, path)) : transform(v, path);
        continue;
      }
      out[k] = transform(v, path);
    }

    if (isPlainObject(node.properties)) {
      const origRequired = new Set(
        Array.isArray(node.required)
          ? node.required.filter((x): x is string => typeof x === 'string')
          : [],
      );
      const nextProps: JsonRecord = {};
      const allKeys = Object.keys(node.properties);

      for (const propKey of allKeys) {
        const rawProp = node.properties[propKey];
        const transformedProp = transform(rawProp, [...path, propKey]);
        if (!origRequired.has(propKey) && isPlainObject(transformedProp)) {
          if (!schemaAllowsNull(transformedProp)) {
            coercedNullablePaths.push([...path, propKey]);
            nextProps[propKey] = makeNullableSchema(transformedProp);
          } else {
            nextProps[propKey] = transformedProp;
          }
        } else {
          nextProps[propKey] = transformedProp;
        }
      }

      out.type = 'object';
      out.properties = nextProps;
      out.required = allKeys;
      out.additionalProperties = false;
    }

    return out;
  };

  return {
    schema: transform(rawSchema, []) as Record<string, unknown>,
    coercedNullablePaths,
  };
}

export function stripNullsAtCoercedPaths(
  value: unknown,
  coercedNullablePaths: string[][],
): unknown {
  if (coercedNullablePaths.length === 0) return value;

  const stripAt = (node: unknown, pathParts: string[], depth: number): void => {
    if (node === null || typeof node !== 'object') return;
    if (depth >= pathParts.length) return;

    const seg = pathParts[depth]!;
    if (seg === '*') {
      if (Array.isArray(node)) {
        for (const el of node) {
          stripAt(el, pathParts, depth + 1);
        }
      }
      return;
    }

    if (!Array.isArray(node)) {
      const rec = node as JsonRecord;
      if (depth === pathParts.length - 1) {
        if (rec[seg] === null) {
          delete rec[seg];
        }
      } else {
        stripAt(rec[seg], pathParts, depth + 1);
      }
    }
  };

  const clone = structuredClone(value);
  for (const pathParts of coercedNullablePaths) {
    stripAt(clone, pathParts, 0);
  }
  return clone;
}

export function toAnthropicToolSchema(
  rawSchema: Record<string, unknown>,
): Record<string, unknown> {
  const transform = (node: unknown): unknown => {
    if (Array.isArray(node)) {
      return node.map(transform);
    }
    if (!isPlainObject(node)) {
      return node;
    }
    const out: JsonRecord = {};
    for (const [k, v] of Object.entries(node)) {
      if (k === '$schema') continue;
      out[k] = transform(v);
    }
    if (isPlainObject(out.properties)) {
      out.type = 'object';
      if (out.additionalProperties === undefined) {
        out.additionalProperties = false;
      }
    }
    return out;
  };

  const transformed = transform(rawSchema) as JsonRecord;
  if (!transformed.type) {
    transformed.type = 'object';
  }
  return transformed;
}

export function extractJsonString(rawText: string): string {
  const trimmed = rawText.trim();
  const fenced = trimmed.match(/^```(?:json)?\s*([\s\S]*?)\s*```$/i);
  if (fenced?.[1]) {
    return fenced[1].trim();
  }
  return trimmed;
}

export function parseAndValidateJson<T>(
  rawJsonOrValue: unknown,
  schema: ZodType<T>,
  meta: { ms: number; provider: LlmProvider; model: string },
  coercedNullablePaths: string[][] = [],
): GenerateJSONResult<T> {
  let parsedValue = rawJsonOrValue;
  if (typeof rawJsonOrValue === 'string') {
    const cleaned = extractJsonString(rawJsonOrValue);
    if (!cleaned) {
      return {
        ok: false,
        reason: 'invalid',
        ms: meta.ms,
        error: 'Empty JSON response',
      };
    }
    try {
      parsedValue = JSON.parse(cleaned);
    } catch {
      return {
        ok: false,
        reason: 'invalid',
        ms: meta.ms,
        error: 'Malformed JSON syntax',
      };
    }
  }

  const normalized = stripNullsAtCoercedPaths(parsedValue, coercedNullablePaths);
  const zodRes = schema.safeParse(normalized);
  if (!zodRes.success) {
    const issuesSummary = zodRes.error.issues
      .slice(0, 4)
      .map((iss) => `${iss.path.join('.') || 'root'}: ${iss.message}`)
      .join('; ');
    return {
      ok: false,
      reason: 'invalid',
      ms: meta.ms,
      error: issuesSummary || 'Schema validation failed',
    };
  }

  return {
    ok: true,
    data: zodRes.data,
    ms: meta.ms,
    provider: meta.provider,
    model: meta.model,
  };
}
