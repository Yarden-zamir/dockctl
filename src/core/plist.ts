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

/** Seconds between the Unix epoch and the plist epoch, 2001-01-01. */
const PLIST_EPOCH = 978_307_200;

/** Parses the binary form, which is how the Dock's own file is stored. Matches `parsePlistXml` value for value. */
export function parsePlistBinary(bytes: Uint8Array): PlistValue {
  const fail = (reason: string): never => {
    throw new PlistParseError(`invalid binary plist: ${reason}`);
  };
  const ascii = (start: number, length: number) => String.fromCharCode(...bytes.subarray(start, start + length));
  if (bytes.length < 40 || ascii(0, 8) !== "bplist00") fail("no bplist00 header");

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const uint = (offset: number, size: number): number => {
    if (offset < 0 || offset + size > bytes.length) fail("offset out of range");
    let result = 0;
    for (let i = 0; i < size; i++) result = result * 256 + bytes[offset + i]!;
    return result;
  };
  const trailer = bytes.length - 32;
  const offsetSize = bytes[trailer + 6]!;
  const refSize = bytes[trailer + 7]!;
  const count = uint(trailer + 8, 8);
  const top = uint(trailer + 16, 8);
  const table = uint(trailer + 24, 8);
  const sized = (size: number) => size >= 1 && size <= 8;
  if (!sized(offsetSize) || !sized(refSize) || top >= count || table + count * offsetSize > trailer) fail("damaged trailer");

  const open = new Set<number>();
  const object = (ref: number): PlistValue => {
    if (ref >= count) fail("object reference out of range");
    if (open.has(ref)) fail("object contains itself");
    const start = uint(table + ref * offsetSize, offsetSize);
    const marker = uint(start, 1);
    const kind = marker >> 4;
    const low = marker & 0x0f;

    // Sizes of 15 and up follow as an integer object.
    let body = start + 1;
    const length = (): number => {
      if (low !== 0x0f) return low;
      const width = 1 << (uint(body, 1) & 0x0f);
      const size = uint(body + 1, width);
      body += 1 + width;
      return size;
    };
    const slice = (size: number): Uint8Array => {
      if (body + size > bytes.length) fail("object runs past the end");
      return bytes.subarray(body, body + size);
    };
    const refs = (from: number, size: number) =>
      Array.from({ length: size }, (_, i) => uint(from + i * refSize, refSize));

    switch (kind) {
      case 0x0:
        if (marker === 0x08) return false;
        if (marker === 0x09) return true;
        return fail(`unsupported object 0x${marker.toString(16)}`);
      case 0x1: {
        const width = 1 << low;
        slice(width);
        if (width === 8) return view.getBigInt64(body);
        // CoreFoundation stores unsigned 64-bit values in 16 bytes; the upper half is zero.
        if (width === 16) return view.getBigUint64(body + 8);
        return BigInt(uint(body, width));
      }
      case 0x2:
        slice(1 << low);
        return low === 2 ? view.getFloat32(body) : view.getFloat64(body);
      case 0x3: {
        slice(8);
        const date = new Date((view.getFloat64(body) + PLIST_EPOCH) * 1000);
        return new PlistDate(date.toISOString().replace(/\.\d+Z$/, "Z"));
      }
      case 0x4: {
        const size = length();
        return new PlistData(btoa(Array.from(slice(size), (byte) => String.fromCharCode(byte)).join("")));
      }
      case 0x5: {
        const size = length();
        return Array.from(slice(size), (byte) => String.fromCharCode(byte)).join("");
      }
      case 0x6: {
        const size = length();
        slice(size * 2);
        let text = "";
        for (let i = 0; i < size; i++) text += String.fromCharCode(view.getUint16(body + i * 2));
        return text;
      }
      case 0xa: {
        const size = length();
        open.add(ref);
        const array = refs(body, size).map(object);
        open.delete(ref);
        return array;
      }
      case 0xd: {
        const size = length();
        open.add(ref);
        const values = refs(body + size * refSize, size);
        const dict: PlistDict = {};
        refs(body, size).forEach((key, i) => {
          const name = object(key);
          if (typeof name !== "string") return fail("dictionary key is not a string");
          dict[name] = object(values[i]!);
        });
        open.delete(ref);
        return dict;
      }
      default:
        return fail(`unsupported object 0x${marker.toString(16)}`);
    }
  };
  return object(top);
}

/** Parses either form, by its header. */
export function parsePlist(bytes: Uint8Array): PlistValue {
  const isBinary = String.fromCharCode(...bytes.subarray(0, 6)) === "bplist";
  return isBinary ? parsePlistBinary(bytes) : parsePlistXml(new TextDecoder().decode(bytes));
}
