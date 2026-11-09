// Just enough TOML to read the [mcp_servers.*] tables of Codex's config.toml:
// table headers, strings ("basic" and 'literal'), numbers, booleans and arrays (one or more lines).
// Inline tables, dates and multi-line strings are skipped; anything unreadable is ignored.

type Value = string | number | boolean | Value[];
export type Table = { [key: string]: Value | Table };

export function splitKey(key: string): string[] {
  const parts: string[] = [];
  let i = 0;
  while (i < key.length) {
    const ch = key[i];
    if (ch === " " || ch === "\t" || ch === ".") {
      i++;
    } else if (ch === '"' || ch === "'") {
      const end = key.indexOf(ch, i + 1);
      parts.push(key.slice(i + 1, end < 0 ? undefined : end));
      i = end < 0 ? key.length : end + 1;
    } else {
      let j = i;
      while (j < key.length && key[j] !== "." && key[j] !== " ") j++;
      parts.push(key.slice(i, j));
      i = j;
    }
  }
  return parts;
}

// Reads one value starting at src[i]; returns [value, next index].
function readValue(src: string, i: number): [Value | undefined, number] {
  while (src[i] === " " || src[i] === "\t") i++;
  const ch = src[i];
  if (ch === '"') {
    let out = "";
    i++;
    while (i < src.length && src[i] !== '"') {
      if (src[i] === "\\") {
        const n = src[i + 1];
        const map: Record<string, string> = { n: "\n", t: "\t", r: "\r", '"': '"', "\\": "\\" };
        if (n === "u" || n === "U") {
          const len = n === "u" ? 4 : 8;
          out += String.fromCodePoint(parseInt(src.slice(i + 2, i + 2 + len), 16));
          i += 2 + len;
          continue;
        }
        out += map[n] ?? n;
        i += 2;
      } else {
        out += src[i++];
      }
    }
    return [out, i + 1];
  }
  if (ch === "'") {
    const end = src.indexOf("'", i + 1);
    return [src.slice(i + 1, end), end + 1];
  }
  if (ch === "[") {
    const arr: Value[] = [];
    i++;
    for (;;) {
      while (i < src.length && /[\s,]/.test(src[i])) i++;
      if (src[i] === "#") {
        while (i < src.length && src[i] !== "\n") i++;
        continue;
      }
      if (i >= src.length || src[i] === "]") return [arr, i + 1];
      const [v, next] = readValue(src, i);
      if (next <= i) return [arr, src.length];
      if (v !== undefined) arr.push(v);
      i = next;
    }
  }
  let j = i;
  while (j < src.length && !/[\s,\]#]/.test(src[j])) j++;
  const word = src.slice(i, j);
  if (word === "true") return [true, j];
  if (word === "false") return [false, j];
  const num = Number(word.replace(/_/g, ""));
  return [word && !Number.isNaN(num) ? num : undefined, j];
}

function tableAt(root: Table, path: string[]): Table {
  let t = root;
  for (const k of path) {
    const next = t[k];
    if (next && typeof next === "object" && !Array.isArray(next)) t = next as Table;
    else t = t[k] = {};
  }
  return t;
}

export function parseToml(src: string): Table {
  const root: Table = {};
  let current = root;
  let i = 0;
  while (i < src.length) {
    // Start of a line.
    while (i < src.length && /[ \t\r\n]/.test(src[i])) i++;
    if (i >= src.length) break;
    if (src[i] === "#") {
      while (i < src.length && src[i] !== "\n") i++;
      continue;
    }
    const lineEnd = src.indexOf("\n", i) < 0 ? src.length : src.indexOf("\n", i);
    if (src[i] === "[") {
      const isArray = src[i + 1] === "[";
      const close = src.indexOf(isArray ? "]]" : "]", i);
      const header = src.slice(i + (isArray ? 2 : 1), close);
      current = tableAt(root, splitKey(header));
      i = lineEnd;
      continue;
    }
    const eq = src.indexOf("=", i);
    if (eq < 0 || eq > lineEnd) {
      i = lineEnd;
      continue;
    }
    const keyPath = splitKey(src.slice(i, eq).trim());
    const [value, next] = readValue(src, eq + 1);
    if (value !== undefined && keyPath.length > 0) {
      const target = tableAt(current, keyPath.slice(0, -1));
      target[keyPath[keyPath.length - 1]] = value;
    }
    i = Math.max(next, i + 1);
    // Skip the rest of the line (comments, trailing junk).
    const rest = src.indexOf("\n", i);
    i = rest < 0 ? src.length : rest;
  }
  return root;
}
