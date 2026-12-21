// The subset of JSON Schema (draft 07) that the configuration of a gear uses,
// enough to build a form from it and to check what the form holds. The Mixer
// validates the whole scenario when it is uploaded; this is the first check, so
// that an operator sees what is wrong beside the field and not after the upload.

export type Schema = {
  type?: string;
  title?: string;
  description?: string;
  enum?: unknown[];
  default?: unknown;
  properties?: Record<string, Schema>;
  required?: string[];
  additionalProperties?: boolean | Schema;
  items?: Schema;
  minimum?: number;
  maximum?: number;
  exclusiveMinimum?: number;
  exclusiveMaximum?: number;
};

export type Issue = { path: string; message: string };

export const join = (path: string, key: string | number) => (path === '' ? String(key) : `${path}.${key}`);

const isUnset = (v: unknown) => v === undefined || v === null || v === '';

const isObject = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

// validate checks a value against a schema and lists what is wrong, each with
// the path of the field. An empty string stands for "not set", as in the form.
export function validate(schema: Schema, value: unknown, path = ''): Issue[] {
  const out: Issue[] = [];
  const bad = (message: string) => out.push({ path, message });
  if (value === undefined) return out;

  if (schema.enum && !schema.enum.includes(value)) {
    bad(`Must be one of: ${schema.enum.join(', ')}.`);
    return out;
  }
  switch (schema.type) {
    case 'string':
      if (typeof value !== 'string') bad('Must be text.');
      break;
    case 'integer':
    case 'number': {
      if (typeof value !== 'number' || Number.isNaN(value)) {
        bad('Must be a number.');
        break;
      }
      if (schema.type === 'integer' && !Number.isInteger(value)) bad('Must be a whole number.');
      if (schema.minimum !== undefined && value < schema.minimum) bad(`Must be at least ${schema.minimum}.`);
      if (schema.maximum !== undefined && value > schema.maximum) bad(`Must be at most ${schema.maximum}.`);
      if (schema.exclusiveMinimum !== undefined && value <= schema.exclusiveMinimum) bad(`Must be more than ${schema.exclusiveMinimum}.`);
      if (schema.exclusiveMaximum !== undefined && value >= schema.exclusiveMaximum) bad(`Must be less than ${schema.exclusiveMaximum}.`);
      break;
    }
    case 'boolean':
      if (typeof value !== 'boolean') bad('Must be true or false.');
      break;
    case 'array':
      if (!Array.isArray(value)) {
        bad('Must be a list.');
        break;
      }
      // An item that was added and not filled in would be written as null.
      value.forEach((v, i) => {
        if (isUnset(v)) out.push({ path: join(path, i), message: 'Required.' });
        else if (schema.items) out.push(...validate(schema.items, v, join(path, i)));
      });
      break;
    case 'object': {
      if (!isObject(value)) {
        bad('Must be a set of fields.');
        break;
      }
      for (const key of schema.required ?? []) {
        if (value[key] === undefined || value[key] === '') out.push({ path: join(path, key), message: 'Required.' });
      }
      for (const [key, v] of Object.entries(value)) {
        const sub = schema.properties?.[key];
        if (sub) out.push(...validate(sub, v, join(path, key)));
        else if (isObject(schema.additionalProperties)) {
          if (isUnset(v)) out.push({ path: join(path, key), message: 'Required.' });
          else out.push(...validate(schema.additionalProperties, v, join(path, key)));
        }
        else if (schema.additionalProperties === false) out.push({ path: join(path, key), message: 'Not a field of this configuration.' });
      }
      break;
    }
  }
  return out;
}

// blank is what a new entry of this schema starts as.
export function blank(schema: Schema): unknown {
  switch (schema.type) {
    case 'object':
      return {};
    case 'array':
      return [];
    case 'boolean':
      return false;
    default:
      return undefined;
  }
}
