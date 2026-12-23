// Presets from remotes/: read their YAML and recognise the remote they describe. No network and no
// DOM in here, so it runs in Node too (tests/learner/test_presets.js).
const Presets = (() => {
  const A = typeof module !== "undefined" ? require("./analysis.js") : Analysis;

  // ---------------------------------------------------------------- YAML

  /**
   * The part of YAML that presets use: nested maps and lists, { } and [ ], quotes and comments.
   * Anything else (anchors, multi-line text) is an error, so a preset is never read wrongly.
   */
  function parseYaml(text) {
    const lines = [];
    for (const raw of text.split(/\r?\n/)) {
      const line = stripComment(raw).trimEnd();
      if (!line.trim() || line === "---") continue;
      const last = lines[lines.length - 1];
      if (last && openBrackets(last.text) > 0) last.text += ` ${line.trim()}`;
      else lines.push({ indent: line.length - line.trimStart().length, text: line.trim() });
    }
    let at = 0;

    function block(indent) {
      return isItem(lines[at].text) ? list(indent) : map(indent);
    }

    function list(indent) {
      const out = [];
      while (at < lines.length && lines[at].indent === indent && isItem(lines[at].text)) {
        const rest = lines[at].text.slice(1).trimStart();
        if (rest && (splitKey(rest) || isItem(rest))) {
          // "- id: x" starts a map that goes on in the lines below, lined up with "id".
          lines[at] = { indent: indent + lines[at].text.length - rest.length, text: rest };
          out.push(block(lines[at].indent));
        } else {
          at++;
          out.push(rest ? inline(rest) : nested(indent));
        }
      }
      return out;
    }

    function map(indent) {
      const out = Object.create(null);
      while (at < lines.length && lines[at].indent === indent && !isItem(lines[at].text)) {
        const pair = splitKey(lines[at].text);
        if (!pair) throw new Error(`Cannot read "${lines[at].text}"`);
        at++;
        const listBelow = !pair.value && at < lines.length && lines[at].indent === indent && isItem(lines[at].text);
        out[pair.key] = pair.value ? inline(pair.value) : listBelow ? list(indent) : nested(indent);
      }
      return out;
    }

    const nested = (indent) => (at < lines.length && lines[at].indent > indent ? block(lines[at].indent) : null);

    if (!lines.length) return null;
    const result = block(lines[0].indent);
    if (at < lines.length) throw new Error(`Cannot read "${lines[at].text}"`);
    return result;
  }

  const isItem = (text) => text === "-" || text.startsWith("- ");

  /** Call `each(char, index)` for every character outside quotes, until it returns true. */
  function scan(text, each) {
    let quote = "";
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (quote) {
        if (c === "\\" && quote === '"') i++;
        else if (c === quote) quote = "";
      } else if ((c === '"' || c === "'") && !/[\w.)-]/.test(text[i - 1] || "")) quote = c;
      else if (each(c, i)) return;
    }
  }

  function stripComment(line) {
    let end = line.length;
    scan(line, (c, i) => c === "#" && (i === 0 || /\s/.test(line[i - 1])) && ((end = i), true));
    return line.slice(0, end);
  }

  function openBrackets(text) {
    let open = 0;
    scan(text, (c) => {
      if (c === "{" || c === "[") open++;
      if (c === "}" || c === "]") open--;
    });
    return open;
  }

  function splitKey(text) {
    if (/^[{[]/.test(text)) return null;
    let at = -1;
    scan(text, (c, i) => c === ":" && (i === text.length - 1 || text[i + 1] === " ") && ((at = i), true));
    return at < 1 ? null : { key: String(scalar(text.slice(0, at).trim())), value: text.slice(at + 1).trim() };
  }

  function scalar(text) {
    if (text[0] === '"') return JSON.parse(text);
    if (text[0] === "'") return text.slice(1, -1).replace(/''/g, "'");
    if (/^[|>&*]/.test(text)) throw new Error(`Cannot read "${text}"`);
    if (/^(0|-?[1-9]\d*|0x[0-9a-f]+)$/i.test(text)) return Number(text);
    if (/^(true|false)$/i.test(text)) return text.toLowerCase() === "true";
    return text === "" || text === "~" || text === "null" ? null : text;
  }

  /** A value on one line: a scalar, { } or [ ]. */
  function inline(text) {
    const close = { "{": "}", "[": "]" }[text[0]];
    if (!close) return scalar(text);
    if (!text.endsWith(close)) throw new Error(`Cannot read "${text}"`);
    const inner = text.slice(1, -1);
    const parts = [];
    let depth = 0;
    let from = 0;
    scan(inner, (c, i) => {
      if (c === "{" || c === "[") depth++;
      if (c === "}" || c === "]") depth--;
      if (c === "," && depth === 0) {
        parts.push(inner.slice(from, i));
        from = i + 1;
      }
    });
    parts.push(inner.slice(from));
    const items = parts.map((p) => p.trim()).filter(Boolean);
    if (close === "]") return items.map(inline);
    const out = Object.create(null);
    for (const item of items) {
      const pair = splitKey(item);
      if (!pair) throw new Error(`Cannot read "${item}"`);
      out[pair.key] = inline(pair.value);
    }
    return out;
  }

  // ---------------------------------------------------------------- presets

  /** Variables whose value is read from the remote; every other one needs a default. */
  const LEARNED = {
    address: "XN297 address",
    sync: "first bytes on the air",
    payload_prefix: "payload bytes before the key code",
  };

  /** <ic>-<purpose>-<model>.yaml, see remotes/README.md. The purpose itself can contain a "-". */
  function parseFileName(file) {
    const m = /^([a-z0-9]+)-(fan-light|[a-z]+)-(.+)\.yaml$/.exec(file);
    return m && { file, ic: m[1], purpose: m[2], product: m[3] };
  }

  const hexBytes = (value) => A.parseHex(String(value).replace(/[\s:-]/g, ""));
  const codeBytes = (value) => (typeof value === "number" ? [value] : hexBytes(value));

  function milliseconds(value) {
    const m = /^([\d.]+)\s*(ms|s)$/.exec(value);
    if (!m) throw new Error(`Cannot read the time "${value}"`);
    return Number(m[1]) * (m[2] === "s" ? 1000 : 1);
  }

  /** What the page needs from a preset. Throws if it uses something the page does not know. */
  function parsePreset(file, text) {
    const doc = parseYaml(text);
    const defaults = doc.defaults || {};
    const learned = new Set();
    const fill = (value) => {
      if (typeof value === "string")
        return value.replace(/\$\{(\w+)\}/g, (whole, name) => {
          if (name in LEARNED) {
            learned.add(name);
            return whole;
          }
          if (!(name in defaults)) throw new Error(`The preset needs a value for "${name}"`);
          return defaults[name] ?? "";
        });
      if (Array.isArray(value)) return value.map(fill);
      if (value && typeof value === "object") return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, fill(v)]));
      return value;
    };
    if (!Array.isArray(doc.rf_remote) || doc.rf_remote.length !== 1) throw new Error("The preset does not describe one remote");
    const { framing, payload, commands } = fill(doc.rf_remote[0]);
    const type = framing.type || "xn297";
    const rate = A.RATES.find((r) => r.yaml === String(framing.data_rate || "1mbps").toLowerCase());
    if (!["xn297", "raw"].includes(type) || !rate) throw new Error("The preset uses a format this page does not know");
    const fixedBytes = (value) => (/\$\{/.test(value) ? null : hexBytes(value));

    const phase = (p, frames) => p && { code: codeBytes(p.code), frames: p.frames ?? frames };
    // The name without the variable parts: "${name_prefix}Up" is "Up".
    const titles = new Map();
    for (const key of [...(doc.rf_remote[0].commands.keys || []), ...(doc.rf_remote[0].commands.hold_keys || [])])
      titles.set(key.id, key.button?.name ? key.button.name.replace(/\$\{\w+\}/g, "").trim() : "");
    const titleOf = (id) => titles.get(id) || id.replace(/_/g, " ");
    const list = (commands.keys || []).map((k) => ({
      id: k.id,
      name: titleOf(k.id),
      short: { kind: "key", code: codeBytes(k.code), frames: k.frames ?? 2 },
      hold: null,
    }));
    for (const k of commands.hold_keys || []) {
      const hold = { start: phase(k.start, 1), loop: phase(k.loop), end: phase(k.end, 1) };
      const key = list.find((c) => `${c.id}_hold` === k.id);
      if (key) key.hold = hold;
      else list.push({ id: k.id, name: titleOf(k.id), short: null, hold });
    }
    const codes = list.flatMap((c) => [c.short, c.hold?.start, c.hold?.loop, c.hold?.end]).filter(Boolean).map((p) => p.code);
    if (!codes.length || codes.some((c) => c.length !== codes[0].length)) throw new Error("The preset has no usable key codes");

    return {
      ...parseFileName(file),
      // The first comment line says what the remote is.
      title: (/^#\s*(\S.*)$/m.exec(text) || [])[1] || file,
      type,
      rate: rate.id,
      channels: [].concat(framing.channels),
      address: type === "xn297" ? fixedBytes(framing.address) : null,
      scrambled: framing.scrambled ?? true,
      sync: type === "raw" ? fixedBytes(framing.sync) : null,
      tokens: String(payload.format).trim().split(/\s+/),
      checksum: payload.checksum && payload.checksum.type !== "none" ? payload.checksum : null,
      interval: milliseconds(payload.frame_interval ?? "90ms"),
      commands: list,
      codes,
      learned: Object.keys(LEARNED).filter((name) => learned.has(name)),
    };
  }

  /** Positions of everything in a payload of `size` bytes, or null if the format has another length. */
  function layoutFor(preset, size) {
    const codeSize = preset.codes[0].length;
    const known = preset.tokens.reduce((n, t) => n + (t === "{code}" ? codeSize : t === "${payload_prefix}" ? 0 : 1), 0);
    const prefixSize = size - known;
    if (preset.tokens.includes("${payload_prefix}") ? prefixSize < 1 : prefixSize !== 0) return null;
    const layout = { size, fixed: [], prefix: null, from: 0, to: 0, sequence: null, sum: -1 };
    let at = 0;
    for (const token of preset.tokens) {
      if (token === "{code}") {
        layout.from = at;
        at += codeSize;
        layout.to = at - 1;
      } else if (token === "${payload_prefix}") {
        layout.prefix = [at, at + prefixSize];
        at += prefixSize;
      } else {
        if (token === "{seq}") layout.sequence = { at, interval: preset.interval };
        else if (token === "{sum}") layout.sum = at;
        else layout.fixed.push([at, parseInt(token, 16)]);
        at++;
      }
    }
    return layout;
  }

  /** Does this payload fit the preset? Returns its layout, or null. */
  function fits(preset, payload) {
    const layout = layoutFor(preset, payload.length);
    if (!layout || layout.fixed.some(([at, byte]) => payload[at] !== byte)) return null;
    const code = A.hexList(payload.slice(layout.from, layout.to + 1));
    if (!preset.codes.some((c) => A.hexList(c) === code)) return null;
    if (layout.sum >= 0) {
      const { type = "sum8", from = 0, to = layout.sum - 1 } = preset.checksum || {};
      if (A.sumOf(type, payload.slice(from, to + 1)) !== payload[layout.sum]) return null;
      layout.checksum = { type, at: layout.sum, from, to };
    }
    return layout;
  }

  /**
   * Every way to read a packet of unknown format as sync + payload. The start of the packet is not
   * known to the bit, but a long enough key code is easy to find in it.
   */
  function* rawReadings(preset, bits) {
    const MIN_CODE_BITS = 24;
    const codeBits = new Set(preset.codes.map((c) => A.toBits(c)));
    const after = preset.tokens.length - 1 - preset.tokens.indexOf("{code}");
    for (const code of codeBits) {
      if (code.length < MIN_CODE_BITS) return;
      const at = bits.indexOf(code);
      if (at < 0) continue;
      const pad = 8 - (at % 8); // the end of the preamble completes the first byte
      const lead = (bits[0] === "1" ? "10101010" : "01010101").slice(8 - pad);
      const end = at + code.length + after * 8;
      if (end > bits.length) continue;
      const bytes = A.toBytes(lead + bits.slice(0, end));
      if (preset.sync) {
        if (preset.sync.every((b, i) => bytes[i] === b)) yield { sync: preset.sync, payload: bytes.slice(preset.sync.length) };
        continue;
      }
      // Where the sync ends does not matter for what is sent, as long as the parts fit.
      const longest = preset.tokens.includes("${payload_prefix}") ? 3 : bytes.length;
      for (let n = longest; n >= 1; n--) yield { sync: bytes.slice(0, n), payload: bytes.slice(n) };
    }
  }

  /**
   * Compare packets (from Analysis.decodeCaptures) with a preset. Returns null if they do not fit,
   * else the values of this remote and a model that Analysis can send.
   */
  function match(preset, format, rate, packets) {
    if (preset.type !== format.type || preset.rate !== rate || !packets.length) return null;
    if (format.type === "xn297") {
      if (preset.scrambled !== format.scrambled) return null;
      if (preset.address && A.hexList(preset.address) !== A.hexList(format.address)) return null;
    }
    const found = new Map();
    for (const p of packets) {
      const readings = format.type === "xn297" ? [{ sync: [], payload: p.bytes }] : rawReadings(preset, p.bits);
      for (const { sync, payload } of readings) {
        const layout = fits(preset, payload);
        if (!layout) continue;
        const prefix = layout.prefix ? payload.slice(...layout.prefix) : [];
        const key = `${A.hexList(sync)}|${A.hexList(prefix)}`;
        const entry = found.get(key) || { count: 0, sync, prefix, payload, layout };
        entry.count++;
        found.set(key, entry);
        break;
      }
    }
    const best = [...found.values()].sort((a, b) => b.count - a.count)[0];
    // XN297 packets passed a CRC, others can be damaged.
    if (!best || best.count < 2 || best.count < packets.length * (format.type === "xn297" ? 0.8 : 0.3)) return null;

    const skip = best.sync.length;
    const l = best.layout;
    const values = {
      address: format.type === "xn297" ? A.hexList(format.address, ":") : "",
      sync: A.hexList(best.sync),
      payload_prefix: A.hexList(best.prefix),
    };
    return {
      preset,
      values: preset.learned.map((name) => ({ name, value: values[name], note: LEARNED[name] })),
      model: {
        format,
        rate,
        channels: preset.channels,
        interval: preset.interval,
        commands: preset.commands,
        missing: [],
        layout: {
          size: l.size + skip,
          base: [...best.sync, ...best.payload],
          from: l.from + skip,
          to: l.to + skip,
          sequence: l.sequence && { ...l.sequence, at: l.sequence.at + skip },
          checksum: l.checksum
            ? { type: l.checksum.type, at: l.checksum.at + skip, from: l.checksum.from + skip, to: l.checksum.to + skip }
            : null,
        },
      },
    };
  }

  return { parseYaml, parseFileName, parsePreset, match };
})();

if (typeof module !== "undefined") module.exports = Presets;
