// Turns received packets into a remote description. No DOM and no network access here, so
// tests/learner can run this file with Node.js.
//
// Bits are handled as strings of "0" and "1" in on-air order; bytes as arrays of numbers.

const Analysis = (() => {
  const RATES = [
    { id: 1, yaml: "1mbps", label: "1 Mbps" },
    { id: 2, yaml: "2mbps", label: "2 Mbps" },
    { id: 0, yaml: "250kbps", label: "250 kbps" },
  ];
  const XN297_SYNC = [0x71, 0x0f, 0x55];
  const MAX_PACKET = 32; // bytes one nRF24 transmission can carry
  const EVENT_GAP_MS = 300; // silence that separates two key presses
  const PRESS_GAP_MS = 500; // the same while counting presses for the user, who should not see one press as two
  const MIN_RAW_BITS = 48; // sync word plus at least 3 bytes
  const RAW_INTERVAL_MS = 20; // frame length used when there is no sequence number

  const hex = (b) => b.toString(16).toUpperCase().padStart(2, "0");
  const hexList = (bytes, sep = " ") => bytes.map(hex).join(sep);
  const parseHex = (text) => (text.match(/../g) || []).map((h) => parseInt(h, 16));
  const toBits = (bytes) => bytes.map((b) => b.toString(2).padStart(8, "0")).join("");
  const toBytes = (bits) => (bits.match(/.{8}/g) || []).map((b) => parseInt(b, 2));
  const median = (list) => [...list].sort((a, b) => a - b)[Math.floor(list.length / 2)];
  const unique = (list) => [...new Set(list)];

  // ---------------------------------------------------------------- XN297

  const reverseByte = (b) => parseInt(b.toString(2).padStart(8, "0").split("").reverse().join(""), 2);

  /** On-air bytes after the sync word. Same as rf_remote/xn297.cpp. */
  function xn297Encode(address, payload, scrambled) {
    let lfsr = scrambled ? 0xe3b14be0 : 0;
    let crc = 0xffff;
    const out = [];
    const plain = [...address].reverse().concat(payload.map(reverseByte));
    for (const b of plain) {
      crc ^= b << 8;
      for (let i = 0; i < 8; i++) crc = (crc & 0x8000 ? (crc << 1) ^ 0x1021 : crc << 1) & 0xffff;
      const s = lfsr >>> 24;
      lfsr = ((lfsr << 8) | (((s ^ (lfsr >>> 8)) & 0xff) << 4)) >>> 0;
      out.push(b ^ s);
    }
    const c = (~crc ^ (lfsr >>> 16)) & 0xffff;
    return out.concat([c >> 8, c & 0xff]);
  }

  const SCRAMBLE = xn297Encode([0, 0, 0, 0, 0], Array(27).fill(0), true).slice(0, 32);

  /**
   * Decode a normal-mode XN297 packet from the bytes after the sync word: undo the scrambling,
   * encode again and compare, which checks the CRC. The CRC does not depend on where the address
   * ends, so a 5-byte address is assumed; the bytes on the air are the same either way.
   */
  function xn297Decode(air) {
    for (const scrambled of [true, false]) {
      const plain = air.map((b, i) => (scrambled ? b ^ SCRAMBLE[i] : b));
      const address = plain.slice(0, 5).reverse();
      const payload = plain.slice(5).map(reverseByte);
      for (let len = 1; 5 + len + 2 <= air.length; len++) {
        const again = xn297Encode(address, payload.slice(0, len), scrambled);
        if (again.every((b, i) => b === air[i])) return { address, scrambled, payload: payload.slice(0, len) };
      }
    }
    return null;
  }

  // Some 1 Mbps remotes send a long carrier instead of a 0101 preamble, so a 1 Mbps receiver never
  // locks. At 2 Mbps the carrier looks like a preamble and every bit arrives twice. A packet is then
  // twice as long and does not fit in the nRF24's 32 bytes, so it is received in sections: the
  // nRF24 starts storing after its address, and any known part of the packet can be the address.
  // First the sync word is the address, which shows how the packet starts. Then the end of that
  // known start is the address, which gives the rest. The CRC covers both, so it proves the result.

  const SECTION_BITS = 20; // packet bits in a 5-byte address when every bit is doubled
  const doubled = (bits) => bits.replace(/./g, "$&$&");

  /** The nRF24 address that starts storing right after `known`, or null if it would match too early. */
  function sectionAddress(prefix) {
    const known = toBits([...XN297_SYNC, ...prefix]);
    const tail = known.slice(-SECTION_BITS);
    if (known.indexOf(tail) !== known.length - SECTION_BITS) return null;
    return toBytes(doubled(tail));
  }

  /** The packet after the sync word, from either half of the doubled bits. */
  const joinSection = (prefix, data) =>
    [0, 1].map((half) => prefix.concat(toBytes([...toBits(data)].filter((_, i) => i % 2 === half).join(""))));

  const decodeAir = (format, data) =>
    format.doubled ? joinSection(format.prefix, data).map(xn297Decode).find(Boolean) || null : xn297Decode(data);

  /**
   * How many of the captures, received with sectionAddress([]), really are the start of an XN297
   * packet: every bit has to be there twice. Noise and a bare carrier do not pass.
   */
  function countSections(captures) {
    const PAIRS = 48;
    const twice = (bits) => Array.from({ length: PAIRS }, (_, i) => bits[2 * i] === bits[2 * i + 1]).filter(Boolean).length;
    return captures.filter((c) => twice(toBits(c.data)) >= PAIRS - 4).length;
  }

  /**
   * `captures` were received with sectionAddress([]). Returns the formats to try for the rest of
   * the packet, shortest known start first: a longer start reaches further into a long packet.
   */
  function sectionCandidates(captures) {
    const starts = new Map();
    for (const c of captures) {
      const air = joinSection([], c.data)[0];
      const key = hexList(air.slice(0, 5));
      starts.set(key, [...(starts.get(key) || []), air]);
    }
    const best = [...starts.values()].sort((a, b) => b.length - a.length)[0];
    if (!best || best.length < 3) return [];
    const common = best[0].findIndex((b, i) => best.some((air) => air[i] !== b));
    const known = common < 0 ? best[0].length : common;
    return [5, 8, 11]
      .filter((n) => n <= known)
      .map((n) => ({ type: "xn297", doubled: true, prefix: best[0].slice(0, n) }))
      .filter((f) => sectionAddress(f.prefix));
  }

  /**
   * `captures` are packets received with the XN297 sync word as address, or with the address of
   * a candidate from sectionCandidates().
   */
  function detectXn297(captures, candidate = {}, atLeast = 3) {
    const seen = new Map();
    for (const c of captures) {
      const p = decodeAir(candidate, c.data);
      if (!p) continue;
      const key = hexList(p.address) + p.scrambled;
      const entry = seen.get(key) || { count: 0, address: p.address, scrambled: p.scrambled };
      entry.count++;
      seen.set(key, entry);
    }
    const best = [...seen.values()].sort((a, b) => b.count - a.count)[0];
    if (!best || best.count < atLeast) return null;
    return { ...candidate, type: "xn297", address: best.address, scrambled: best.scrambled, count: best.count };
  }

  // ---------------------------------------------------------------- unknown sync words

  const WORD = 32;

  /**
   * Constant and short repeating patterns say nothing: noise and preambles are full of them. A bare
   * carrier is received as 0101 that skips a bit now and then, so nearly repeating counts as well.
   */
  function isPlain(word) {
    for (let period = 1; period <= 4; period++) if (word.slice(period) === word.slice(0, -period)) return true;
    const changes = [...word].filter((bit, i) => i > 0 && bit !== word[i - 1]).length;
    if (changes < 5 || changes > WORD - 6) return true;
    const ones = word.split("1").length - 1;
    return ones < 6 || ones > WORD - 6;
  }

  /**
   * Find the bytes every packet starts with. `captures` were received with an address that
   * matches any preamble, so most of them are noise. A real packet always contains the same
   * bits, at a varying offset; noise never repeats 32 bits.
   */
  function detectSync(captures) {
    const streams = captures.map((c) => toBits(c.data));
    const words = new Map();
    streams.forEach((bits, index) => {
      const own = new Set();
      for (let i = 0; i + WORD <= bits.length; i++) own.add(bits.substr(i, WORD));
      for (const w of own) {
        if (isPlain(w)) continue;
        if (!words.has(w)) words.set(w, []);
        words.get(w).push(index);
      }
    });
    let anchor = null;
    let members = [];
    for (const [w, list] of words)
      if (list.length > members.length) {
        anchor = w;
        members = list;
      }
    if (members.length < 4) return null;

    // Line the packets up on the anchor and grow the common part in both directions.
    const lined = members.map((i) => ({ bits: streams[i], at: streams[i].indexOf(anchor) }));
    const commonBit = (offset) => {
      const values = lined.map((l) => l.bits[l.at + offset]).filter((b) => b !== undefined);
      if (values.length < 3 || values.length < lined.length * 0.4) return null;
      const ones = values.filter((b) => b === "1").length;
      if (ones >= values.length * 0.85) return "1";
      if (ones <= values.length * 0.15) return "0";
      return null;
    };
    let common = anchor;
    let start = 0;
    for (let b; (b = commonBit(start - 1)) !== null; start--) common = b + common;
    for (let b; (b = commonBit(start + common.length)) !== null; ) common += b;

    // Drop the 0101 preamble: the packet starts where two equal bits follow each other.
    let first = 0;
    while (first + 1 < common.length && common[first] !== common[first + 1]) first++;
    common = common.slice(first);
    if (common.length < 24) return null;

    // Later packets are lined up on the anchor, so take it as early as possible: further on it
    // could contain the code of the key that was held.
    let anchorAt = -(start + first);
    for (let i = 0; i < anchorAt; i++) {
      const word = common.substr(i, WORD);
      if (word.length === WORD && !isPlain(word)) {
        anchor = word;
        anchorAt = i;
      }
    }
    return { type: "raw", start: common, anchor, anchorAt, count: members.length };
  }

  /** Rate and nRF24 address (on-air order) that receive a format sent at `rate`. */
  function listenSettings(format, rate) {
    if (format.doubled) return { rate: 2, address: sectionAddress(format.prefix) };
    return { rate, address: format.type === "xn297" ? XN297_SYNC : toBytes(format.start.slice(0, 24)) };
  }

  // ---------------------------------------------------------------- packets -> payloads

  /** Packets that belong to the format, as { ms, bytes } (xn297) or { ms, bits } (raw). */
  function decodeCaptures(format, captures) {
    const out = [];
    for (const c of captures) {
      if (format.type === "xn297") {
        const p = decodeAir(format, c.data);
        if (p && p.scrambled === format.scrambled && hexList(p.address) === hexList(format.address))
          out.push({ ms: c.ms, bytes: p.payload });
      } else {
        const bits = format.start.slice(0, 24) + toBits(c.data);
        const at = bits.indexOf(format.anchor);
        if (at < 0) continue;
        // The receiver may lock a few bits late when the packet starts with a repeating pattern.
        const shift = at - format.anchorAt;
        out.push({ ms: c.ms, bits: shift < 0 ? format.start.slice(0, -shift) + bits : bits.slice(shift) });
      }
    }
    return out;
  }

  /** Key presses heard so far, as { from, to } in ms. `packets` come from decodeCaptures(). */
  function findPresses(packets) {
    const presses = [];
    for (const { ms } of packets) {
      const last = presses[presses.length - 1];
      if (last && ms - last.to <= PRESS_GAP_MS) last.to = ms;
      else presses.push({ from: ms, to: ms });
    }
    return presses;
  }

  const commonPrefix = (a, b) => {
    const n = Math.min(a.length, b.length);
    let i = 0;
    while (i < n && a[i] === b[i]) i++;
    return i;
  };

  /**
   * Length of a raw packet in bits. There is no length field: repeats of one packet agree up to
   * its end and differ in the noise after it.
   */
  function rawLength(packets) {
    const lengths = [];
    for (let i = 0; i < packets.length; i++)
      for (let j = i + 1; j < Math.min(i + 5, packets.length); j++)
        lengths.push(commonPrefix(packets[i].bits, packets[j].bits));
    if (lengths.length < 3) return 0;
    lengths.sort((a, b) => a - b);
    return lengths[Math.floor(lengths.length * 0.85)];
  }

  /** Split into key presses, each a list of runs of the same payload. */
  function toEvents(packets) {
    const events = [];
    let last = null;
    for (const p of packets) {
      if (!last || p.ms - last.ms > EVENT_GAP_MS) events.push([]);
      const runs = events[events.length - 1];
      const run = runs[runs.length - 1];
      if (run && hexList(run.bytes) === hexList(p.bytes)) {
        run.to = p.ms;
        run.count++;
      } else {
        runs.push({ bytes: p.bytes, from: p.ms, to: p.ms, count: 1 });
      }
      last = p;
    }
    return events;
  }

  /** Raw packets have no known CRC, so a packet that was seen only once counts as damaged. */
  function dropDamaged(packets) {
    const counts = new Map();
    for (const p of packets) {
      const key = hexList(p.bytes);
      counts.set(key, (counts.get(key) || 0) + 1);
    }
    return packets.filter((p) => counts.get(hexList(p.bytes)) >= 2);
  }

  // ---------------------------------------------------------------- payload structure

  const sumOf = (type, bytes) => bytes.reduce((a, b) => (type === "xor8" ? a ^ b : (a + b) & 0xff), 0);

  function findChecksum(payloads, varying, minFrom) {
    if (payloads.length < 4) return null;
    for (const at of [...varying].reverse())
      for (const type of ["sum8", "xor8"])
        for (let from = minFrom; from < at - 1; from++)
          if (payloads.every((p) => sumOf(type, p.slice(from, at)) === p[at])) return { type, at, from, to: at - 1 };
    return null;
  }

  /** A byte that counts up while a key is held. */
  function findSequence(holds, columns) {
    for (const at of columns) {
      const steps = [];
      let time = 0;
      let total = 0;
      for (const runs of holds)
        for (let i = 1; i < runs.length; i++) {
          const step = (runs[i].bytes[at] - runs[i - 1].bytes[at] + 256) & 0xff;
          steps.push(step);
          if (step >= 1 && step <= 4) {
            time += runs[i].from - runs[i - 1].from;
            total += step;
          }
        }
      const good = steps.filter((s) => s >= 1 && s <= 4).length;
      if (good >= 5 && good >= steps.length * 0.85) return { at, interval: Math.max(5, Math.round(time / total)) };
    }
    return null;
  }

  function inferLayout(keys, minFrom) {
    const events = keys.flatMap((k) => [...k.short, ...k.hold]);
    const payloads = unique(events.flat().map((r) => hexList(r.bytes, ""))).map(parseHex);
    if (!payloads.length) return null;
    const size = payloads[0].length;
    const varying = [];
    for (let i = 0; i < size; i++) if (payloads.some((p) => p[i] !== payloads[0][i])) varying.push(i);

    let checksum = findChecksum(payloads, varying, minFrom);
    let sequence = findSequence(
      keys.flatMap((k) => k.hold),
      varying.filter((i) => !checksum || i !== checksum.at),
    );
    const special = () => [checksum && checksum.at, sequence && sequence.at].filter((i) => typeof i === "number");
    let code = varying.filter((i) => !special().includes(i));
    if (!code.length) {
      // Only one code seen, for example when a single key was recorded.
      const free = [...Array(size).keys()].filter((i) => !special().includes(i));
      if (!free.length) return null;
      code = [free[free.length - 1]];
    }
    let from = code[0];
    let to = code[code.length - 1];
    if (special().some((i) => i >= from && i <= to)) {
      // The special bytes are mixed with the code bytes: replay everything as recorded.
      checksum = sequence = null;
      from = varying[0];
      to = varying[varying.length - 1];
    }
    // Bytes before `fixed` are the same in every packet and in no checksum.
    const fixed = Math.min(from, varying.length ? varying[0] : size, checksum ? checksum.from : size);
    return { size, base: payloads[0], from, to, checksum, sequence, fixed };
  }

  // ---------------------------------------------------------------- key behaviour

  /** One press as phases: the same code for some time, the sequence number ignored. */
  function toPhases(runs, layout) {
    const phases = [];
    for (const r of runs) {
      const code = r.bytes.slice(layout.from, layout.to + 1);
      const last = phases[phases.length - 1];
      if (last && hexList(last.code) === hexList(code)) {
        last.to = r.to;
        last.lastBytes = r.bytes;
      } else {
        phases.push({ code, from: r.from, to: r.to, firstBytes: r.bytes, lastBytes: r.bytes });
      }
    }
    for (const p of phases) {
      p.ms = p.to - p.from;
      if (layout.sequence) {
        const at = layout.sequence.at;
        const steps = (p.lastBytes[at] - p.firstBytes[at] + 256) & 0xff;
        p.frames = Math.max(steps + 1, Math.round(p.ms / layout.sequence.interval));
      } else {
        p.frames = Math.max(1, Math.round(p.ms / RAW_INTERVAL_MS));
      }
    }
    return phases;
  }

  const limitFrames = (n) => Math.min(n, 1000);
  const phase = (p) => ({ code: p.code, frames: limitFrames(p.frames) });

  /** Short press: the shape most of the recorded presses agree on. */
  function describeShort(events, layout) {
    const presses = events.map((e) => toPhases(e, layout)).filter((p) => p.length);
    if (!presses.length) return null;
    const count = median(presses.map((p) => p.length));
    const same = presses.filter((p) => p.length === count);
    const pick = same[0];
    const frames = (i) => limitFrames(Math.max(layout.sequence ? 2 : 1, median(same.map((p) => p[i].frames))));
    if (count === 1) return { kind: "key", code: pick[0].code, frames: frames(0) };
    // Press packet, then a release packet: sent as a hold key with a fixed duration.
    return {
      kind: "press_release",
      loop: { code: pick[0].code },
      end: { code: pick[count - 1].code, frames: frames(count - 1) },
      duration: Math.max(20, median(same.map((p) => p[0].ms))),
    };
  }

  /** Long press: the longest phase is what repeats while the key is down. */
  function describeHold(events, layout, short) {
    const phases = events.map((e) => toPhases(e, layout)).sort((a, b) => b.length - a.length)[0];
    if (!phases || !phases.length) return null;
    const longest = phases.reduce((best, p, i) => (p.ms > phases[best].ms ? i : best), 0);
    if (phases[longest].ms < 700) return null; // the remote stops by itself: nothing to hold
    const out = { loop: { code: phases[longest].code } };
    if (longest > 0) out.start = phase(phases[longest - 1]);
    if (longest < phases.length - 1) out.end = phase(phases[phases.length - 1]);
    // The short press is already a press packet plus a release packet: only its duration differs.
    if (short && short.kind === "press_release" && !out.start) out.sameAsShort = true;
    return out;
  }

  /**
   * Build the remote description.
   * recordings: [{ name, short: captures, hold: captures }]; format comes from detect*().
   */
  function build(format, rate, channels, recordings) {
    const decoded = recordings.map((r) => ({
      name: r.name,
      short: decodeCaptures(format, r.short),
      hold: decodeCaptures(format, r.hold),
    }));
    const toKeys = (clean) =>
      decoded.map((d) => ({ name: d.name, short: toEvents(clean(d.short)), hold: toEvents(clean(d.hold)) }));

    if (format.type === "xn297") {
      const sizes = decoded.flatMap((d) => [...d.short, ...d.hold]).map((p) => p.bytes.length);
      if (!sizes.length) return { error: "No packets of this remote were recorded." };
      const size = median(sizes);
      return finish(format, rate, channels, toKeys((list) => list.filter((p) => p.bytes.length === size)));
    }

    const length = rawLength(decoded.flatMap((d) => [...d.short, ...d.hold]));
    if (length < MIN_RAW_BITS) return { error: "The packets do not repeat, so their length is unknown." };
    // Which bit starts a byte is unknown when the preamble runs into the sync word. Try all of
    // them, starting with "right after the preamble", and only move on if that explains more bytes
    // as a counter or a checksum.
    let best = null;
    for (let pad = 8; pad >= 1; pad--) {
      const size = Math.floor((pad + length) / 8);
      if (size > MAX_PACKET) continue;
      const lead = (format.start[0] === "1" ? "10101010" : "01010101").slice(8 - pad); // end of the preamble
      const bytesOf = (p) => toBytes((lead + p.bits).slice(0, size * 8));
      const model = finish(
        format,
        rate,
        channels,
        toKeys((list) => dropDamaged(list.filter((p) => p.bits.length >= length).map((p) => ({ ms: p.ms, bytes: bytesOf(p) })))),
      );
      if (model.error) {
        best = best || model;
        continue;
      }
      const l = model.layout;
      model.score = (l.checksum ? 1 : 0) + (l.sequence ? 1 : 0);
      if (!best || best.error || model.score > best.score) best = model;
    }
    return best || { error: "The packet is too long for the nRF24 (32 bytes at most)." };
  }

  function finish(format, rate, channels, keys) {
    const layout = inferLayout(keys, format.type === "raw" ? 1 : 0);
    if (!layout) return { error: "No packet was received twice. Move the remote closer and record again." };
    if (format.type === "raw" && layout.fixed < 1) return { error: "No common start was found." };
    const commands = [];
    const missing = [];
    for (const k of keys) {
      const short = describeShort(k.short, layout);
      const hold = describeHold(k.hold, layout, short);
      if (short || hold) commands.push({ name: k.name, short, hold });
      else missing.push(k.name);
    }
    if (!commands.length) return { error: "No key press was recognised." };
    const interval = layout.sequence ? layout.sequence.interval : RAW_INTERVAL_MS;
    return { format, rate, channels, layout, commands, missing, interval };
  }

  // ---------------------------------------------------------------- output

  /** How many leading bytes go into `sync:`; the rest of a raw packet is the payload. */
  const syncSize = (model) => (model.format.type === "raw" ? Math.min(3, model.layout.fixed) : 0);

  function buildPacket(model, code, seq) {
    const l = model.layout;
    const bytes = [...l.base];
    code.forEach((b, i) => (bytes[l.from + i] = b));
    if (l.sequence) bytes[l.sequence.at] = seq & 0xff;
    if (l.checksum) bytes[l.checksum.at] = sumOf(l.checksum.type, bytes.slice(l.checksum.from, l.checksum.to + 1));
    if (model.format.type === "raw") return bytes;
    return [0x55, 0x55, ...XN297_SYNC, ...xn297Encode(model.format.address, bytes, model.format.scrambled)];
  }

  /** Frames of a test transmission, the same ones the suggested YAML would send. */
  function testFrames(model, command, long, holdMs) {
    const parts = [];
    if (!long && command.short.kind === "key") {
      parts.push([command.short.code, command.short.frames]);
    } else {
      const c = long ? command.hold : command.short;
      if (c.start) parts.push([c.start.code, c.start.frames]);
      const left = (long ? holdMs : c.duration) - (c.start ? c.start.frames * model.interval : 0);
      if (left > 0) parts.push([c.loop.code, Math.max(1, Math.round(left / model.interval))]);
      if (c.end) parts.push([c.end.code, c.end.frames]);
    }
    const out = [];
    let seq = 0;
    for (const [code, frames] of parts) {
      if (!model.layout.sequence) out.push({ hex: hexList(buildPacket(model, code, 0), ""), count: frames });
      else for (let i = 0; i < frames; i++) out.push({ hex: hexList(buildPacket(model, code, seq++), ""), count: 1 });
    }
    return out;
  }

  function slug(name) {
    const s = name.toLowerCase().replace(/[^a-z0-9]+/g, "_").replace(/^_+|_+$/g, "");
    if (!s) return "key";
    return ["on", "off", "yes", "no", "y", "n", "true", "false", "null"].includes(s) ? `key_${s}` : s; // not text in YAML
  }

  const remoteId = (remoteName) => `remote_${slug(remoteName)}`;

  /** Constant bytes at the start of the payload, before the first {code}, {seq} or {sum}. */
  function payloadPrefix(model) {
    const l = model.layout;
    const ends = [l.from, l.sequence ? l.sequence.at : l.size, l.checksum ? l.checksum.at : l.size];
    return l.base.slice(syncSize(model), Math.min(...ends));
  }

  /** Values that can differ between two remotes of one model: they stay out of a preset. */
  function remoteValues(model) {
    const values =
      model.format.type === "xn297"
        ? [{ name: "address", value: hexList(model.format.address, ":"), note: "XN297 address" }]
        : [{ name: "sync", value: hexList(model.layout.base.slice(0, syncSize(model))), note: "first bytes on the air" }];
    const prefix = payloadPrefix(model);
    if (prefix.length) values.push({ name: "payload_prefix", value: hexList(prefix), note: "payload bytes before the key code" });
    return values;
  }

  /**
   * The `rf_remote:` block. With `preset`, everything that belongs to one remote or one user is a
   * package variable instead. `radioId`: the radio to name, empty if the configuration gives it no id.
   */
  function toYaml(model, remoteName, radioId = "", preset = false) {
    const l = model.layout;
    const skip = syncSize(model);
    const codeYaml = (code) => (code.length === 1 ? "0x" + hex(code[0]) : `"${hexList(code)}"`);
    const quote = (text) => JSON.stringify(text.replace(/\//g, "-").replace(/\$/g, "")); // "/" is not allowed, "$" is a variable
    const label = (text) => (preset ? quote(text).replace('"', '"${name_prefix}') : quote(text));
    const prefix = preset ? payloadPrefix(model) : [];
    const format = prefix.length ? ["${payload_prefix}"] : [];
    for (let i = skip + prefix.length; i < l.size; i++) {
      if (i === l.from) format.push("{code}");
      if (i >= l.from && i <= l.to) continue;
      if (l.sequence && i === l.sequence.at) format.push("{seq}");
      else if (l.checksum && i === l.checksum.at) format.push("{sum}");
      else format.push(hex(l.base[i]));
    }
    const out = ["rf_remote:"];
    out.push(`  - id: ${preset ? "${remote_id}" : remoteId(remoteName)}`);
    if (preset) out.push("    device_id: ${device_id}");
    if (radioId) out.push(`    radio: ${radioId}`);
    out.push("    framing:");
    if (model.format.type === "xn297") {
      out.push("      type: xn297");
      out.push(`      address: ${preset ? "${address}" : hexList(model.format.address, ":")}`);
      if (!model.format.scrambled) out.push("      scrambled: false");
    } else {
      out.push("      type: raw");
      out.push(`      sync: "${preset ? "${sync}" : hexList(l.base.slice(0, skip))}"`);
    }
    out.push(`      data_rate: ${RATES.find((r) => r.id === model.rate).yaml}`);
    out.push(`      channels: [${model.channels.join(", ")}]`);
    out.push("    payload:");
    out.push(`      format: "${format.join(" ")}"`);
    out.push(`      frame_interval: ${model.interval}ms`);
    if (l.checksum) {
      const c = l.checksum;
      out.push(`      checksum: { type: ${c.type}, from: ${c.from - skip}, to: ${c.to - skip} }`);
    }

    const used = new Set();
    const newId = (base) => {
      let id = base;
      for (let n = 2; used.has(id); n++) id = `${base}_${n}`;
      used.add(id);
      return id;
    };
    const keys = [];
    const holds = [];
    const phaseYaml = (p) => `{ code: ${codeYaml(p.code)}, frames: ${p.frames} }`;
    const addHold = (id, c, name, duration) => {
      holds.push(`        - id: ${id}`);
      if (c.start) holds.push(`          start: ${phaseYaml(c.start)}`);
      holds.push(`          loop: { code: ${codeYaml(c.loop.code)} }`);
      if (c.end) holds.push(`          end: ${phaseYaml(c.end)}`);
      if (name) holds.push(`          button: { name: ${label(name)}, duration: ${duration}ms }`);
    };
    for (const c of model.commands) {
      const id = newId(slug(c.name));
      if (c.short && c.short.kind === "key") {
        keys.push(`        - id: ${id}`);
        keys.push(`          code: ${codeYaml(c.short.code)}`);
        keys.push(`          frames: ${c.short.frames}`);
        keys.push(`          button: { name: ${label(c.name)} }`);
      } else if (c.short) {
        addHold(id, c.short, c.name, c.short.duration);
      }
      if (c.hold && !c.hold.sameAsShort) {
        // Presets create no entity for a long press; users add one or call rf_remote.send.
        addHold(newId(`${id}_hold`), c.hold, preset ? "" : `${c.name} (hold)`, 1500);
      }
    }
    out.push("    commands:");
    if (keys.length) out.push("      keys:", ...keys);
    if (holds.length) out.push("      hold_keys:", ...holds);
    return out.join("\n") + "\n";
  }

  /** remotes/README.md: <ic>-<purpose>-<model>.yaml */
  function presetFile(model, purpose, product) {
    const name = product.trim().replace(/[^A-Za-z0-9.]+/g, "-").replace(/^[-.]+|[-.]+$/g, "");
    return `${model.format.type}-${purpose}-${name || "MODEL"}.yaml`;
  }

  /** A preset for remotes/: an ESPHome package without the bytes that belong to one remote. */
  function toPreset(model, purpose, product, brand) {
    const values = remoteValues(model);
    const out = [];
    out.push(`# ${[brand, product].map((t) => t.trim()).filter(Boolean).join(" ") || "PRODUCT"} (${purpose}) remote`);
    out.push("#");
    out.push("# Captured with the rf_remote_learner page.");
    out.push("# Remote chip: not checked");
    out.push("# Tested: fill in which keys the product reacts to when sent from this preset");
    if (model.format.doubled) out.push("# The remote sends a long carrier before each packet; this preset sends a normal preamble.");
    out.push("#");
    out.push("# Variables you must set, they can differ for every remote:");
    for (const v of values) out.push(`#   ${v.name.padEnd(15)} ${v.note}`);
    out.push("# Optional variables:");
    out.push("#   remote_id       ESPHome id of this remote");
    out.push("#   name_prefix     text in front of every entity name");
    out.push("#   device_id       id of an ESPHome sub-device for this remote (default: none)");
    if (!model.layout.checksum) {
      out.push("#");
      out.push("# No checksum was recognised. If the codes contain one, they only work with the bytes of the");
      out.push("# remote they were captured from, and another remote has to be captured again.");
    }
    out.push("");
    out.push("defaults:");
    out.push(`  remote_id: ${remoteId(purpose)}`);
    out.push('  name_prefix: ""');
    out.push('  device_id: ""');
    out.push("");
    return out.join("\n") + "\n" + toYaml(model, "", "", true);
  }

  /**
   * How a configuration uses the preset `file`. `values` belong to this remote. `published`: the
   * preset is in the repository already.
   */
  function toPresetUsage(values, remoteName, radioId, file, published = false) {
    const id = remoteId(remoteName);
    const vars = [
      `remote_id: ${id}`,
      ...values.map((v) => `${v.name}: "${v.value}"   # your remote: ${v.note}`),
      '# name_prefix: "Bedroom "   # optional: text in front of every entity name',
      "# device_id: bedroom_light_device   # optional: an ESPHome sub-device for this remote",
    ];
    const fromGitHub = [
      "packages:",
      `  ${id}:`,
      "    url: https://github.com/andy840119/esphome-nrf24-remote",
      "    files:",
      `      - path: remotes/${file}`,
      "        vars:",
      ...vars.map((v) => `          ${v}`),
    ];
    const fromFile = [
      "packages:",
      `  ${id}: !include`,
      `    file: ${file}   # the preset, saved next to this configuration`,
      "    vars:",
      ...vars.map((v) => `      ${v}`),
    ];
    const out = published ? fromGitHub : fromFile;
    if (radioId) {
      out.push("");
      out.push("rf_remote:");
      out.push(`  - id: !extend ${id}`);
      out.push(`    radio: ${radioId}`);
    }
    if (!published) {
      out.push("");
      out.push("# Once the preset is in the repository, use this instead of the packages block above:");
      out.push(...fromGitHub.map((line) => `# ${line}`));
    }
    return out.join("\n") + "\n";
  }

  /** Channels that got busier while a key was held, best first. */
  function rankChannels(quiet, held) {
    const share = (scan, i) => (scan.sweeps ? scan.hits[i] / scan.sweeps : 0);
    return held.hits
      .map((_, channel) => ({ channel, quiet: share(quiet, channel), held: share(held, channel) }))
      .map((c) => ({ ...c, gain: c.held - c.quiet }))
      .sort((a, b) => b.gain - a.gain);
  }

  return {
    RATES,
    XN297_SYNC,
    hexList,
    parseHex,
    toBits,
    toBytes,
    xn297Encode,
    xn297Decode,
    detectXn297,
    detectSync,
    listenSettings,
    sectionAddress,
    sectionCandidates,
    countSections,
    decodeCaptures,
    findPresses,
    build,
    buildPacket,
    testFrames,
    toYaml,
    presetFile,
    toPreset,
    remoteValues,
    toPresetUsage,
    sumOf,
    rankChannels,
  };
})();

if (typeof module !== "undefined") module.exports = Analysis;
