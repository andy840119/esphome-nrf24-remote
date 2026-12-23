// Presets -> presets.js. Run: node tests/learner/test_presets.js
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const A = require("../../components/rf_remote_learner/analysis.js");
const P = require("../../components/rf_remote_learner/presets.js");

const remotes = path.join(__dirname, "../../remotes");
const read = (file) => fs.readFileSync(path.join(remotes, file), "utf8");
const plain = (value) => JSON.parse(JSON.stringify(value)); // maps without a prototype -> objects

const sum8 = (bytes) => bytes.reduce((a, b) => a + b, 0) & 0xff;
const xn297 = { type: "xn297", address: [0xcc, 0xcc, 0xcc, 0xcc, 0xcc], scrambled: true };

const RAW = `# Lindby Velua lamp
defaults:
  remote_id: remote_light
  name_prefix: ""
  device_id: ""
rf_remote:
  - id: \${remote_id}
    framing: { type: raw, sync: "\${sync}", data_rate: 250kbps, channels: [2, 48, 79] }
    payload:
      format: "\${payload_prefix} {code}"
      frame_interval: 20ms
    commands:
      hold_keys:
        - id: power
          loop: { code: "8B 30 5F C7 CB 14 A1 B6" }
          end: { code: "B9 22 57 5E 4B 9C A1 B6", frames: 79 }
          button: { name: "\${name_prefix}Power", duration: 100ms }
`;

const tests = {
  "Every preset in remotes/ can be used by the page"() {
    const files = fs.readdirSync(remotes).filter((f) => f.endsWith(".yaml"));
    assert(files.length > 0);
    for (const file of files) {
      const preset = P.parsePreset(file, read(file));
      assert(preset.product && preset.commands.length, file);
      assert.strictEqual(preset.ic, preset.type, file);
    }
  },

  "YAML: nesting, quotes, comments and brackets over several lines"() {
    const text = `
a: 1   # comment
"b c": 'it''s # no comment'
url: http://x/y#z
hex: 0x1F
bytes: 42 4B 72
addr: CC:CC:CC
none:
list:
- x
- - 1
  - 2
- k: "v, {w}"
  m: { n: [1, 2], o: "}" }
-
  p: don't
flow: [ 1,
  2 ]   # end
var: \${name_prefix}On
`;
    assert.deepStrictEqual(plain(P.parseYaml(text)), {
      a: 1,
      "b c": "it's # no comment",
      url: "http://x/y#z",
      hex: 31,
      bytes: "42 4B 72",
      addr: "CC:CC:CC",
      none: null,
      list: ["x", [1, 2], { k: "v, {w}", m: { n: [1, 2], o: "}" } }, { p: "don't" }],
      flow: [1, 2],
      var: "${name_prefix}On",
    });
    assert.throws(() => P.parseYaml("a: |\n  text"));
    assert.throws(() => P.parseYaml("a: 1\n   b: 2"));
    assert.throws(() => P.parseYaml("just text"));
  },

  "File names"() {
    assert.deepStrictEqual(P.parseFileName("xn297-light-UEV250.yaml"), {
      file: "xn297-light-UEV250.yaml",
      ic: "xn297",
      purpose: "light",
      product: "UEV250",
    });
    const fan = P.parseFileName("raw-fan-light-Acme-52.yaml");
    assert.deepStrictEqual([fan.purpose, fan.product], ["fan-light", "Acme-52"]);
    assert.strictEqual(P.parseFileName("README.md"), null);
  },

  "UEV250 with another prefix: prefix is learned, packets are the ones the remote sends"() {
    const preset = P.parsePreset("xn297-light-UEV250.yaml", read("xn297-light-UEV250.yaml"));
    const prefix = [0x42, 0x4b, 0x99, 0x01, 0x07, 0x4e, 0x02];
    const packet = (code, seq) => {
      const p = [...prefix, code, seq];
      return [...p, sum8(p)];
    };
    const packets = [0x46, 0x46, 0xc6, 0xc6].map((code, i) => ({ ms: i * 90, bytes: packet(code, i) }));
    const found = P.match(preset, xn297, 1, packets);
    assert(found);
    assert.deepStrictEqual(
      found.values.map((v) => [v.name, v.value]),
      [
        ["address", "CC:CC:CC:CC:CC"],
        ["payload_prefix", A.hexList(prefix)],
      ],
    );
    const down = found.model.commands.find((c) => c.name === "Down");
    assert.deepStrictEqual(down.hold.start, { code: [0x48], frames: 10 });
    const sent = [0x55, 0x55, ...A.XN297_SYNC, ...A.xn297Encode(xn297.address, packet(0x08, 1), true)];
    assert.deepStrictEqual(A.testFrames(found.model, down, false, 0)[1], { hex: A.hexList(sent, ""), count: 1 });

    const usage = A.toPresetUsage(found.values, "bed", "radio_a", preset.file, true);
    assert(usage.includes("- path: remotes/xn297-light-UEV250.yaml"), usage);
    assert(usage.includes(`payload_prefix: "${A.hexList(prefix)}"`), usage);
    assert(!usage.includes("!include"), usage);

    // Not this remote: unknown key code, wrong checksum, other length, other rate, too few packets.
    const other = (change) => packets.map((p) => ({ ms: p.ms, bytes: change([...p.bytes]) }));
    assert.strictEqual(P.match(preset, xn297, 1, packets.map((p, i) => ({ ms: 0, bytes: packet(0x3a, i) }))), null);
    assert.strictEqual(P.match(preset, xn297, 1, other((b) => (b[9]++, b))), null);
    assert.strictEqual(P.match(preset, xn297, 1, other((b) => b.slice(7))), null);
    assert.strictEqual(P.match(preset, xn297, 2, packets), null);
    assert.strictEqual(P.match(preset, xn297, 1, packets.slice(0, 1)), null);
  },

  "Unknown chip: sync and prefix are learned around the key code"() {
    const preset = P.parsePreset("raw-light-Velua.yaml", RAW);
    const lead = A.parseHex("CC CC CC CC B9 A1 99 0D BF 29".replace(/ /g, ""));
    const code = A.parseHex("8B305FC7CB14A1B6");
    const bits = A.toBits([...lead, ...code]) + "0110";
    const packets = [0, 1, 2, 3].map((i) => ({ ms: i, bits: i === 3 ? bits.replace("10001011", "10001111") : bits }));
    const found = P.match(preset, { type: "raw" }, 0, packets);
    assert(found);
    const sent = A.parseHex(A.testFrames(found.model, found.model.commands[0], true, 100)[0].hex);
    assert.deepStrictEqual(sent, [0xaa, ...lead, ...code]);
    assert.deepStrictEqual(
      found.values.map((v) => v.value).join(" "),
      A.hexList([0xaa, ...lead]),
    );
    assert.strictEqual(P.match(preset, { type: "raw" }, 0, packets.map((p) => ({ ...p, bits: p.bits.slice(9, 60) }))), null);
  },

  "A preset the page does not understand is refused"() {
    assert.throws(() => P.parsePreset("raw-light-x.yaml", RAW.replace("20ms", "${speed}")), /speed/);
    assert.throws(() => P.parsePreset("raw-light-x.yaml", RAW.replace("type: raw", "type: cc2500")), /does not know/);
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
