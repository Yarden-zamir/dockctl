// Minimal XML property-list reader and writer. No dependencies, so the same file runs in the
// CLI (Bun) and in the Raycast/Tinycast extension (JavaScriptCore or Node).
//
// `plutil -convert json` refuses the real Dock plist because tiles carry `<data>` bookmarks, so we
// convert to XML instead and keep every value type intact for a lossless round trip.

export class PlistData {
  constructor(public readonly base64: string) {}
}

export class PlistDate {
  constructor(public readonly iso: string) {}
}

/** Integers are bigint so 64-bit values (GUIDs, mod dates) survive a round trip exactly. */
export type PlistValue =
  | string
  | bigint
  | number
  | boolean
  | PlistData
  | PlistDate
  | PlistValue[]
  | PlistDict;

export interface PlistDict {
  [key: string]: PlistValue;
}

const ENTITIES: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };

function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-fA-F]+|#[0-9]+|[a-z]+);/g, (whole, body: string) => {
    if (body.startsWith("#x")) return String.fromCodePoint(parseInt(body.slice(2), 16));
    if (body.startsWith("#")) return String.fromCodePoint(parseInt(body.slice(1), 10));
    return ENTITIES[body] ?? whole;
  });
}

function encodeEntities(text: string): string {
  return text.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export class PlistParseError extends Error {}

/** Parses the XML form of a property list (what `plutil -convert xml1` emits). */
export function parsePlistXml(xml: string): PlistValue {
  const tokens = xml.matchAll(/<(\/?)([A-Za-z0-9]+)(?:\s[^>]*?)?(\/?)>|<\?[^>]*\?>|<!--[\s\S]*?-->|<![^>]*>/g);
  let position = 0;
  type Token = { close: boolean; name: string; selfClosing: boolean; start: number; end: number };
  const list: Token[] = [];
  for (const match of tokens) {
    if (!match[2]) continue; // declaration, comment or doctype
    list.push({
      close: match[1] === "/",
      name: match[2],
      selfClosing: match[3] === "/",
      start: match.index!,
      end: match.index! + match[0].length,
    });
  }

  const expect = (name: string, close: boolean): Token => {
    const token = list[position++];
    if (!token || token.name !== name || token.close !== close) {
      throw new PlistParseError(`expected <${close ? "/" : ""}${name}> near token ${position}`);
    }
    return token;
  };

  const textOf = (name: string): string => {
    const open = list[position - 1]!;
    if (open.selfClosing) return "";
    const close = expect(name, true);
    return decodeEntities(xml.slice(open.end, close.start));
  };

  const value = (): PlistValue => {
    const token = list[position++];
    if (!token || token.close) throw new PlistParseError(`unexpected token at ${position}`);
    switch (token.name) {
      case "dict": {
        const dict: PlistDict = {};
        if (token.selfClosing) return dict;
        while (list[position] && !(list[position]!.close && list[position]!.name === "dict")) {
          expect("key", false);
          const key = textOf("key");
          dict[key] = value();
        }
        expect("dict", true);
        return dict;
      }
      case "array": {
        const array: PlistValue[] = [];
        if (token.selfClosing) return array;
        while (list[position] && !(list[position]!.close && list[position]!.name === "array")) {
          array.push(value());
        }
        expect("array", true);
        return array;
      }
      case "string":
        return textOf("string");
      case "integer":
        return BigInt(textOf("integer").trim());
      case "real":
        return Number(textOf("real").trim());
      case "true":
        if (!token.selfClosing) expect("true", true);
        return true;
      case "false":
        if (!token.selfClosing) expect("false", true);
        return false;
      case "data":
        return new PlistData(textOf("data").replace(/\s+/g, ""));
      case "date":
        return new PlistDate(textOf("date").trim());
      default:
        throw new PlistParseError(`unsupported plist element <${token.name}>`);
    }
  };

  expect("plist", false);
  const root = value();
  expect("plist", true);
  return root;
}

function write(value: PlistValue, indent: string, out: string[]): void {
  const inner = indent + "\t";
  if (typeof value === "string") out.push(`${indent}<string>${encodeEntities(value)}</string>`);
  else if (typeof value === "bigint") out.push(`${indent}<integer>${value}</integer>`);
  else if (typeof value === "number") {
    if (!Number.isFinite(value)) throw new Error(`cannot store ${value} in a plist`);
    out.push(`${indent}<real>${value}</real>`);
  } else if (typeof value === "boolean") out.push(`${indent}<${value}/>`);
  else if (value instanceof PlistData) out.push(`${indent}<data>${value.base64}</data>`);
  else if (value instanceof PlistDate) out.push(`${indent}<date>${value.iso}</date>`);
  else if (Array.isArray(value)) {
    if (value.length === 0) return void out.push(`${indent}<array/>`);
    out.push(`${indent}<array>`);
    for (const item of value) write(item, inner, out);
    out.push(`${indent}</array>`);
  } else {
    const keys = Object.keys(value);
    if (keys.length === 0) return void out.push(`${indent}<dict/>`);
    out.push(`${indent}<dict>`);
    for (const key of keys) {
      out.push(`${inner}<key>${encodeEntities(key)}</key>`);
      write(value[key]!, inner, out);
    }
    out.push(`${indent}</dict>`);
  }
}

/** Serializes to XML; `plutil -convert binary1` turns it into what the Dock writes itself. */
export function serializePlistXml(value: PlistValue): string {
  const out = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
  ];
  write(value, "", out);
  out.push("</plist>", "");
  return out.join("\n");
}

/** Plist values as plain JSON (for `backup`): bigint, data and dates become tagged objects. */
export function plistToJson(value: PlistValue): unknown {
  if (typeof value === "bigint") return { $int: value.toString() };
  if (value instanceof PlistData) return { $data: value.base64 };
  if (value instanceof PlistDate) return { $date: value.iso };
  if (Array.isArray(value)) return value.map(plistToJson);
  if (value && typeof value === "object") {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, plistToJson(v)]));
  }
  return value;
}

export function plistFromJson(value: unknown): PlistValue {
  if (typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") return Number.isInteger(value) ? BigInt(value) : value;
  if (Array.isArray(value)) return value.map(plistFromJson);
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record);
    if (keys.length === 1) {
      if (typeof record.$int === "string") return BigInt(record.$int);
      if (typeof record.$data === "string") return new PlistData(record.$data);
      if (typeof record.$date === "string") return new PlistDate(record.$date);
    }
    return Object.fromEntries(keys.map((k) => [k, plistFromJson(record[k])]));
  }
  throw new Error(`cannot convert ${JSON.stringify(value)} to a plist value`);
}
