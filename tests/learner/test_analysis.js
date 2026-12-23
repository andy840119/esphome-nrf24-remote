// Simulated remotes -> analysis.js. Run: node tests/learner/test_analysis.js [output directory]
// With an output directory, the suggested YAML of every case is written there, so it can be
// checked with `esphome config`.
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const A = require("../../components/rf_remote_learner/analysis.js");

// Fixed seed: a failing run can be repeated.
let state = 12345;
const random = () => {
  state = (Math.imul(state, 1103515245) + 12345) >>> 0;
  return (state >>> 8) / 0x1000000;
};
const noise = (n) => Array.from({ length: n }, () => (random() < 0.5 ? "0" : "1")).join("");

/** What the nRF24 hands over: 32 bytes after the first match of `address`, or null. */
function receive(air, address) {
  const at = air.indexOf(address);
  const start = at + address.length;
  return at < 0 || start + 256 > air.length ? null : A.toBytes(air.substr(start, 256));
}
const onAir = (preamble, bytes) => noise(40) + A.toBits([preamble, ...bytes]) + noise(400);

/** A remote is a function (key, long) -> [{ ms, bytes }]: the packets heard on one channel. */
function record(remote, format, keys, damage = 0) {
  const address = A.toBits(A.listenSettings(format, 1).address);
  const listen = (packets, offset) =>
    packets
      .map((p) => {
        const bytes = [...p.bytes];
        if (random() < damage) for (let i = 14; i < bytes.length; i++) bytes[i] = Math.floor(random() * 256);
        return { ms: p.ms + offset, data: receive((remote.air || ((b) => onAir(remote.preamble, b)))(bytes), address) };
      })
      .filter((c) => c.data);
  return keys.map((key) => ({
    name: key,
    short: [0, 1, 2].flatMap((n) => listen(remote.press(key, false), n * 5000)),
    hold: listen(remote.press(key, true), 0),
  }));
}

/** Reception with an address that matches any preamble, among mostly noise. */
function promiscuous(remote, key, count) {
  const captures = [];
  for (let i = 0; i < 120; i++) captures.push({ ms: i, data: A.toBytes(noise(256)) });
  const packets = remote.press(key, true);
  for (let i = 0; i < count; i++) {
    const p = packets[Math.floor(random() * packets.length)];
    const bits = A.toBits([remote.preamble, ...p.bytes]).slice(8 - Math.floor(random() * 6)) + noise(400);
    captures.push({ ms: i, data: A.toBytes(bits.slice(0, 256)) });
  }
  return captures;
}

const outDir = process.argv[2];
function save(name, model) {
  const yaml = A.toYaml(model, name);
  const file = A.presetFile(model, "light", `Test ${name}`);
  const preset = A.toPreset(model, "light", `Test ${name}`, "Acme");
  const usage = A.toPresetUsage(A.remoteValues(model), name, "", file);
  // A preset is public: the bytes of the captured remote belong in the usage only.
  const prefix = usage.match(/payload_prefix: "([^"]+)"/)[1];
  assert(!preset.includes(prefix), preset);
  assert(preset.includes('"${payload_prefix} '), preset);
  if (outDir) {
    fs.writeFileSync(path.join(outDir, `${name}.yaml`), yaml);
    fs.writeFileSync(path.join(outDir, file), preset);
    fs.writeFileSync(path.join(outDir, `${name}-usage.yaml`), usage);
  }
  return yaml;
}

const tests = {
  "XN297 encoder gives the same bytes as rf_remote/xn297.cpp"() {
    const payload = A.parseHex("424B7200074E0008237F");
    const cc = [0xcc, 0xcc, 0xcc, 0xcc, 0xcc];
    assert.strictEqual(A.hexList(A.xn297Encode(cc, payload, true), ""), "2F7D872649FE37280D4EFE8802AD104C08");
    assert.strictEqual(A.hexList(A.xn297Encode(cc, payload, false), ""), "CCCCCCCCCC42D24E00E0720010C4FE53CF");
    assert.strictEqual(A.hexList(A.xn297Encode([1, 2, 3, 4], payload.slice(0, 3), true), ""), "E7B249EBC76EABFCAF");
  },

  "XN297 with counter and checksum (UEV250 layout, normal preamble)"() {
    const address = [0xcc, 0xcc, 0xcc, 0xcc, 0xcc];
    const codes = { On: 0x00, Off: 0x01, Up: 0x06 };
    let seq = 250;
    const packet = (code) => {
      const p = [0x42, 0x4b, 0x72, 0x00, 0x07, 0x4e, 0x00, code, seq++ & 0xff];
      return [...A.XN297_SYNC, ...A.xn297Encode(address, [...p, p.reduce((a, b) => a + b) & 0xff], true)];
    };
    const remote = {
      preamble: 0x55,
      press(key, long) {
        const out = [];
        for (let f = 0; f < (long ? 40 : 2); f++) {
          const bytes = packet(codes[key] | (long ? (f < 10 ? 0x40 : 0xc0) : 0));
          for (let i = 0; i < 3; i++) out.push({ ms: f * 90 + i * 25, bytes });
        }
        return out;
      },
    };
    const sync = A.toBits(A.XN297_SYNC);
    const heard = remote.press("Up", true).map((p) => ({ ms: p.ms, data: receive(onAir(0x55, p.bytes), sync) }));
    const format = A.detectXn297(heard);
    assert.deepStrictEqual(format.address, address);
    assert.strictEqual(format.scrambled, true);

    const model = A.build(format, 1, [8], record(remote, format, Object.keys(codes)));
    assert(!model.error, model.error);
    assert.deepStrictEqual([model.layout.from, model.layout.to], [7, 7]);
    assert.strictEqual(model.layout.sequence.at, 8);
    assert.deepStrictEqual(model.layout.checksum, { type: "sum8", at: 9, from: 0, to: 8 });
    assert(Math.abs(model.interval - 90) <= 3, `interval ${model.interval}`);
    const up = model.commands[2];
    assert.deepStrictEqual(up.short, { kind: "key", code: [0x06], frames: 2 });
    assert.deepStrictEqual(up.hold.start, { code: [0x46], frames: 10 });
    assert.deepStrictEqual(up.hold.loop, { code: [0xc6] });
    assert(!up.hold.end);
    const yaml = save("xn297", model);
    assert(yaml.includes('format: "42 4B 72 00 07 4E 00 {code} {seq} {sum}"'), yaml);
  },

  "Lindby Velua: unknown sync, press and release packets, half of them damaged"() {
    // Frames from docs/protocol.md of HenrikBiscuit/lindby-velua-rf-bridge.
    const lead = A.parseHex("CCCCCCCCB9A199");
    const xor = A.parseHex("000000000020778088000020779416 1989".replace(" ", ""));
    const press = A.parseHex("0DBF298B305FC7CB14A1B6DF9A4DDD6B2D");
    const release = A.parseHex("0DBF29B922575E4B9CA1B6ED991EA73EAC");
    assert.strictEqual(xor.length, 17);
    const codes = { "On/off": press, "Brightness up": press.map((b, i) => b ^ xor[i]) };
    const remote = {
      preamble: 0xaa,
      press(key, long) {
        const out = [];
        const end = long ? 4000 : 100;
        for (let ms = 0; ms < end + 1600; ms += 12)
          for (let i = 0; i < 3; i++) out.push({ ms: ms + i, bytes: [...lead, ...(ms < end ? codes[key] : release)] });
        return out;
      },
    };
    const format = A.detectSync(promiscuous(remote, "On/off", 12));
    assert(format, "sync not found");
    const expected = A.toBits([...lead, 0x0d, 0xbf, 0x29]);
    assert(format.start.startsWith(expected), `${format.start} vs ${expected}`);

    const model = A.build(format, 0, [2, 48, 79], record(remote, format, Object.keys(codes), 0.5));
    assert(!model.error, model.error);
    assert.deepStrictEqual(model.layout.base.slice(0, 11), [0xaa, ...lead, 0x0d, 0xbf, 0x29]);
    assert.strictEqual(model.layout.size, 25);
    const up = model.commands[1];
    assert.strictEqual(up.short.kind, "press_release");
    assert.deepStrictEqual(up.short.end.code, release.slice(3));
    assert.deepStrictEqual(up.short.loop.code, codes["Brightness up"].slice(3));
    assert(Math.abs(up.short.duration - 100) < 20, `duration ${up.short.duration}`);
    assert(up.hold.sameAsShort);
    assert.deepStrictEqual(A.buildPacket(model, up.short.loop.code, 0), [0xaa, ...lead, ...codes["Brightness up"]]);
    save("lindby", model);
  },

  "Unknown sync, one code byte, no release packet"() {
    const codes = { On: 0x11, Off: 0x22 };
    const remote = {
      preamble: 0x55,
      press(key, long) {
        const bytes = [0x3c, 0x95, 0xe7, 0x21, 0x5a, codes[key], codes[key] ^ 0xff];
        return Array.from({ length: long ? 300 : 20 }, (_, i) => ({ ms: i * 10, bytes }));
      },
    };
    const format = A.detectSync(promiscuous(remote, "On", 10));
    assert(format);
    const model = A.build(format, 1, [40], record(remote, format, Object.keys(codes)));
    assert(!model.error, model.error);
    assert.deepStrictEqual(model.commands[0].short.kind, "key");
    const sent = A.toBits(A.buildPacket(model, model.commands[1].short.code, 0));
    assert(sent.includes(A.toBits([0x3c, 0x95, 0xe7, 0x21, 0x5a, 0x22, 0xdd]).slice(2)), "sent packet differs");
    save("simple", model);
  },

  "XN297 after a long carrier, received in sections at 2 Mbps (UEV250)"() {
    const address = [0xcc, 0xcc, 0xcc, 0xcc, 0xcc];
    // 10 bytes is the real UEV250; 20 is the longest payload the component can send.
    for (const size of [6, 10, 14, 15, 20])
      for (const scrambled of [true, false]) {
        let seq = 0;
        const codes = { On: 0x00, Up: 0x06 };
        const remote = {
          // Each packet bit twice, after a carrier that a 2 Mbps receiver sees as 0101...
          air: (bytes) => noise(40) + "01".repeat(300 + Math.floor(random() * 4)) + A.toBits(bytes).replace(/./g, "$&$&") + noise(600),
          press(key, long) {
            return Array.from({ length: long ? 40 : 3 }, (_, f) => {
              const code = codes[key] | (long ? (f < 10 ? 0x40 : 0xc0) : 0);
              const p = [...Array.from({ length: size - 3 }, (_, i) => (0x42 + i * 37) & 0xff), code, seq++ & 0xff];
              const payload = [...p, p.reduce((a, b) => a + b) & 0xff];
              return { ms: f * 90, bytes: [...A.XN297_SYNC, ...A.xn297Encode(address, payload, scrambled)] };
            });
          },
        };
        const hear = (known) => {
          const bits = A.toBits(A.sectionAddress(known));
          const packets = [...remote.press("Up", true), ...remote.press("On", true)];
          return packets.map((p) => ({ ms: p.ms, data: receive(remote.air(p.bytes), bits) })).filter((c) => c.data);
        };
        const name = `size ${size}, scrambled ${scrambled}`;
        assert.strictEqual(A.countSections(hear([])), hear([]).length, name);
        const candidates = A.sectionCandidates(hear([]));
        const format = candidates.map((c) => A.detectXn297(hear(c.prefix), c)).find(Boolean);
        assert(format, `not found: ${name}`);
        assert.deepStrictEqual([format.address, format.scrambled], [address, scrambled], name);
        const model = A.build(format, 1, [8], record(remote, format, Object.keys(codes)));
        assert(!model.error, `${name}: ${model.error}`);
        assert.strictEqual(model.layout.size, size, name);
        assert.deepStrictEqual(model.commands[1].hold.loop, { code: [0xc6] }, name);
        assert(A.toYaml(model, "x", "radio_a").includes("radio: radio_a"));
      }
    assert.deepStrictEqual(A.sectionCandidates(Array.from({ length: 50 }, () => ({ data: A.toBytes(noise(256)) }))), []);
  },

  "A bare carrier, received as 0101 that skips a bit, is not a packet"() {
    // Reported from a real nRF24: "sync AA D5 55", then 55 up to the end.
    const carrier = (slips) => {
      let bits = "";
      for (let i = 0, bit = 0; i < 256; i++) {
        bits += bit;
        if (!slips.includes(i)) bit ^= 1;
      }
      return { ms: 0, data: A.toBytes(bits) };
    };
    const captures = Array.from({ length: 100 }, (_, n) => carrier([8, 90 + (n % 3), 200].slice(0, 1 + (n % 3))));
    assert.strictEqual(A.detectSync(captures), null);
    assert.strictEqual(A.countSections(captures), 0);
    assert.strictEqual(A.detectXn297(captures), null);
  },

  "Presses are counted by the silence between them"() {
    const at = (...times) => times.map((ms) => ({ ms }));
    assert.deepStrictEqual(A.findPresses([]), []);
    // A lost packet in a press (270 ms) does not split it.
    assert.deepStrictEqual(A.findPresses(at(0, 90, 360, 1500, 1590, 4000)), [
      { from: 0, to: 360 },
      { from: 1500, to: 1590 },
      { from: 4000, to: 4000 },
    ]);
  },

  "Noise only: nothing is reported"() {
    for (let n = 0; n < 5; n++) {
      const captures = Array.from({ length: 150 }, (_, i) => ({ ms: i, data: A.toBytes(noise(256)) }));
      assert.strictEqual(A.detectSync(captures), null);
      assert.strictEqual(A.detectXn297(captures), null);
      assert.strictEqual(A.countSections(captures), 0);
    }
  },

  "Every packet different: an error, not a wrong result"() {
    const format = { type: "raw", start: A.toBits([0xc3, 0x95, 0xe7, 0x21]), anchor: A.toBits([0xc3, 0x95, 0xe7, 0x21]), anchorAt: 0 };
    const captures = Array.from({ length: 60 }, (_, i) => ({ ms: i * 10, data: [0x21, ...A.toBytes(noise(248))] }));
    assert(A.build(format, 1, [1], [{ name: "x", short: captures, hold: [] }]).error);
  },

  "Channel ranking ignores channels that are always busy"() {
    const quiet = { sweeps: 100, hits: Array.from({ length: 126 }, (_, i) => (i < 20 ? 60 : 0)) };
    const held = { sweeps: 100, hits: quiet.hits.map((h, i) => (i === 48 ? 30 : h)) };
    assert.strictEqual(A.rankChannels(quiet, held)[0].channel, 48);
  },
};

let failed = 0;
for (const [name, run] of Object.entries(tests)) {
  try {
    run();
    console.log(`ok    ${name}`);
  } catch (e) {
    failed++;
    console.log(`FAIL  ${name}\n      ${e.stack}`);
  }
}
process.exit(failed ? 1 : 0);
