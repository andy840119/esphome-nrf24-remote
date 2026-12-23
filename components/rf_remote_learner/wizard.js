// The page itself: runs the radio through the device's small API and leaves the thinking to Analysis.
(() => {
  const $ = (id) => document.getElementById(id);
  const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const A = Analysis;
  const POLL_MS = 150;
  const LAST_CHANNEL = 83; // the 2.4 GHz band ends at 2483.5 MHz
  const SEARCH_MS = 300; // per channel; the UEV250 sends on one about every 90 ms

  let channels = []; // [{ channel, gain, quiet, held, use }]
  let ranking = []; // every channel, the one that got busiest while a key was held first
  let format = null;
  let rate = 1;
  let sendChannels = [];
  let recordings = [];
  let model = null;
  let radio = { chip: "", id: "", ready: true };
  let stopped = false;

  // ---------------------------------------------------------------- device API

  async function call(path, form) {
    const options = form ? { method: "POST", body: new URLSearchParams(form) } : {};
    const response = await fetch(`/learn/api/${path}`, options);
    if (!response.ok) throw new Error((await response.text()) || `The device answered ${response.status}`);
    return response.json();
  }

  /** Receive for `ms`. onPackets gets each new batch and can return true to stop waiting. */
  async function listen(channel, rateId, address, ms, onPackets) {
    let { next } = await call("listen", { ms, channel, rate: rateId, address: A.hexList(address, "") });
    for (const deadline = Date.now() + ms + 5000; Date.now() < deadline; ) {
      await sleep(POLL_MS);
      const reply = await call(`packets?since=${next}`);
      next = reply.next;
      if (onPackets(reply.packets.map(([time, data]) => ({ ms: time, data: A.parseHex(data) })))) return;
      if (!reply.busy) return;
    }
    throw new Error("The radio is busy. Wait for other commands to finish, then try again.");
  }

  async function collect(channel, rateId, address, ms, progress) {
    const all = [];
    const start = Date.now();
    await listen(channel, rateId, address, ms, (packets) => {
      all.push(...packets);
      if (progress) progress(Math.min(1, (Date.now() - start) / ms), all.length);
      return stopped;
    });
    return all;
  }

  // ---------------------------------------------------------------- page helpers

  const unlock = (step) => $(`step${step}`).classList.remove("locked");
  const lockFrom = (step) => {
    for (let i = step; i <= 4; i++) $(`step${i}`).classList.add("locked");
  };

  /** Run one step with every button disabled, and show what went wrong. */
  async function run(bar, action) {
    $("error").textContent = "";
    stopped = false;
    const buttons = [...document.querySelectorAll("button")].filter((b) => b.id !== "detectStop" && !b.disabled);
    buttons.forEach((b) => (b.disabled = true));
    if (bar) $(bar).hidden = false;
    try {
      await action();
    } catch (e) {
      $("error").textContent = e instanceof TypeError ? "Lost the connection to the device. Reload the page." : e.message;
      $("error").scrollIntoView({ block: "center" });
      for (const id of ["scanDo", "detectDo", "recordDo"]) if ($(id).querySelector("svg")) say(id, "");
    }
    if (bar) $(bar).hidden = true;
    buttons.forEach((b) => (b.disabled = false));
    $("finish").disabled = !canFinish();
  }

  function say(id, text, kind = "") {
    $(id).textContent = text;
    $(id).className = `${id.endsWith("Do") && id !== "testDo" ? "do " : ""}${kind}`;
  }

  /**
   * Tell the user what to do with the remote now. `action` picks the picture: wait, ready, click, hold
   * or release. Keep `text` to a few words: there is only a second to read it.
   */
  function cue(id, action, text, detail = "") {
    const box = $(id);
    if (!box.querySelector("svg")) box.replaceChildren($("cue").content.cloneNode(true));
    const set = (element, value) => element.textContent !== value && (element.textContent = value);
    // Unchanged parts stay untouched, or the animation would start again with every update.
    if (box.className !== `cue ${action}`) box.className = `cue ${action}`;
    set(box.querySelector("b"), text);
    set(box.querySelector("span"), detail);
  }

  // ---------------------------------------------------------------- step 1: channel

  /** `onSecond` gets the seconds left. */
  async function scan(ms, from, onSecond) {
    onSecond(ms / 1000);
    await call("scan", { ms });
    const start = Date.now();
    while (Date.now() - start < ms + 5000) {
      await sleep(250);
      const reply = await call("scan");
      onSecond(Math.max(0, Math.ceil((ms - (Date.now() - start)) / 1000)));
      $("scanBar").value = from + Math.min(0.5, (Date.now() - start) / ms / 2);
      if (!reply.busy) return reply;
    }
    throw new Error("The radio is busy. Wait for other commands to finish, then try again.");
  }

  function showChannels() {
    $("channels").replaceChildren(
      ...channels.map((c) => {
        const row = document.createElement("label");
        row.className = "channel";
        const box = document.createElement("input");
        box.type = "checkbox";
        box.checked = c.use;
        box.onchange = () => (c.use = box.checked);
        const name = document.createElement("span");
        name.textContent = `ch ${c.channel} (${2400 + c.channel} MHz)`;
        const bar = document.createElement("div");
        bar.className = "bar";
        const fill = document.createElement("i");
        fill.style.width = `${Math.round(Math.max(0, c.gain) * 100)}%`;
        bar.append(fill);
        row.append(box, name, bar);
        return row;
      }),
    );
  }

  $("scan").onclick = () =>
    run("scanBar", async () => {
      lockFrom(2);
      const quiet = await scan(5000, 0, (left) => cue("scanDo", "wait", "Don't press any key", `${left} s`));
      for (let i = 3; i > 0; i--) {
        cue("scanDo", "ready", "Get ready to hold a key", `${i}`);
        await sleep(1000);
      }
      const held = await scan(7000, 0.5, (left) => cue("scanDo", "hold", "Keep holding a key", `${left} s`));
      const ranked = A.rankChannels(quiet, held);
      ranking = ranked.map((c) => c.channel);
      channels = ranked.slice(0, 10).map((c, i) => ({ ...c, use: i < 4 && c.gain > 0.01 }));
      showChannels();
      if (channels[0].gain > 0.02) say("scanDo", "Let go. The best channels are ticked.", "good");
      else say("scanDo", "No channel got clearly busier. Move the remote closer and try again, or add a channel you know.", "bad");
    });

  $("addChannelButton").onclick = () => {
    const channel = Number($("addChannel").value);
    if ($("addChannel").value === "" || !Number.isInteger(channel) || channel < 0 || channel > 125) return;
    channels = channels.filter((c) => c.channel !== channel);
    channels.unshift({ channel, gain: 0, use: true });
    showChannels();
  };

  $("useChannels").onclick = () => {
    if (!channels.some((c) => c.use)) return say("scanDo", "Tick at least one channel.", "bad");
    lockFrom(2);
    unlock(2);
    $("step2").scrollIntoView();
  };

  // ---------------------------------------------------------------- step 2: rate and prefix

  /** Both preambles; the 00 in front is noise the receiver often sees just before a packet. */
  const PREAMBLES = [
    [0x00, 0x55],
    [0x00, 0xaa],
  ];

  /** Try one step after the other until one recognises the remote. */
  async function runSteps(steps) {
    const total = steps.reduce((sum, s) => sum + s.ms, 0);
    let done = 0;
    for (const s of steps) {
      $("detectInfo").textContent = `Channel ${s.channel}, ${s.rate.label}, ${s.label}`;
      const packets = await collect(s.channel, s.rate.id, s.address, s.ms, (part) => {
        $("detectBar").value = (done + part * s.ms) / total;
      });
      if (stopped) return null;
      const found = await s.find(packets);
      if (stopped) return null;
      if (found) return { format: found, rate: s.sendRate ?? s.rate.id, channel: s.channel };
      done += s.ms;
    }
    return null;
  }

  const rateOf = (id) => A.RATES.find((r) => r.id === id);

  /** Steps that recognise XN297 on one channel. `incomplete` collects channels where only the start arrived. */
  function xn297Steps(channel, incomplete) {
    const known = A.RATES.map((r) => ({
      channel,
      rate: r,
      address: A.XN297_SYNC,
      ms: 900,
      label: "XN297",
      find: (packets) => A.detectXn297(packets),
    }));
    // Received at 2 Mbps, but the remote sends at 1 Mbps.
    const sections = {
      channel,
      rate: rateOf(2),
      address: A.sectionAddress([]),
      ms: 2500,
      label: "XN297 after a long carrier (experimental)",
      sendRate: 1,
      find: async (packets) => {
        for (const candidate of A.sectionCandidates(packets)) {
          $("detectInfo").textContent = `Channel ${channel}: found the start of a packet, receiving the rest`;
          const settings = A.listenSettings(candidate, 1);
          const found = A.detectXn297(await collect(channel, settings.rate, settings.address, 2500), candidate);
          if (found || stopped) return found;
        }
        if (A.countSections(packets) > 0) incomplete.add(channel);
        return null;
      },
    };
    return [...known, sections];
  }

  /**
   * Listen for XN297 on every channel remotes use. The scan in step 1 only measures signal strength,
   * so Wi-Fi can hide the remote; this looks for real packets.
   */
  async function searchXn297(skip, incomplete) {
    const order = [...new Set([...ranking, ...Array.from({ length: LAST_CHANNEL + 1 }, (_, i) => i)])].filter(
      (channel) => channel <= LAST_CHANNEL && !skip.includes(channel),
    );
    for (const [i, channel] of order.entries()) {
      $("detectBar").value = i / order.length;
      $("detectInfo").textContent = `Searching all channels for XN297: channel ${channel} (${i + 1} of ${order.length})`;
      const section = A.countSections(await collect(channel, 2, A.sectionAddress([]), SEARCH_MS));
      if (stopped) return null;
      const plain = section ? null : await collect(channel, 1, A.XN297_SYNC, SEARCH_MS);
      if (stopped) return null;
      if (section || A.detectXn297(plain, {}, 1)) {
        const found = await runSteps(xn297Steps(channel, incomplete));
        if (found || stopped) return found;
      }
    }
    return null;
  }

  async function detect(incomplete) {
    const used = channels.filter((c) => c.use).map((c) => c.channel);
    const ticked = await runSteps(used.flatMap((channel) => xn297Steps(channel, incomplete)));
    if (ticked || stopped) return ticked;
    const searched = await searchXn297(used, incomplete);
    // An XN297 remote that arrives incomplete would only give wrong results as an unknown format.
    if (searched || stopped || incomplete.size) return searched;
    return runSteps(
      used.flatMap((channel) =>
        A.RATES.flatMap((r) =>
          PREAMBLES.map((address) => ({
            channel,
            rate: r,
            address,
            ms: 4000,
            label: "unknown format",
            find: A.detectSync,
          })),
        ),
      ),
    );
  }

  /** Count packets on every candidate channel: the remote may repeat them on several. */
  async function findSendChannels(first) {
    const candidates = [...new Set([first, ...channels.map((c) => c.channel)])];
    const counts = [];
    const settings = A.listenSettings(format, rate);
    for (const [i, channel] of candidates.entries()) {
      $("detectBar").value = i / candidates.length;
      $("detectInfo").textContent = `Counting packets on channel ${channel}`;
      const packets = await collect(channel, settings.rate, settings.address, 700);
      counts.push({ channel, count: A.decodeCaptures(format, packets).length });
    }
    counts.sort((a, b) => b.count - a.count);
    const best = counts.filter((c) => c.count >= 2 && c.count >= counts[0].count * 0.2).slice(0, 3);
    return best.length ? best.map((c) => c.channel) : [first];
  }

  function describeFormat() {
    const speed = A.RATES.find((r) => r.id === rate).label;
    const what =
      format.type === "xn297"
        ? `XN297 format${format.doubled ? " after a long carrier" : ""}, address ${A.hexList(format.address)}`
        : `packets start with ${A.hexList(A.toBytes(format.start.slice(0, 64)))}`;
    $("detectInfo").textContent = `${speed}, ${what}. Channels: ${sendChannels.join(", ")} (strongest first).`;
  }

  function formatReady() {
    describeFormat();
    recordings = [];
    showKeys();
    lockFrom(3);
    unlock(3);
  }

  $("detect").onclick = () =>
    run("detectBar", async () => {
      lockFrom(3);
      $("detectStop").hidden = false;
      cue("detectDo", "hold", "Keep holding a key", "Change to another key now and then.");
      try {
        const incomplete = new Set();
        const found = await detect(incomplete);
        if (!found) {
          $("detectInfo").textContent = "";
          if (stopped) return say("detectDo", "Stopped.");
          if (incomplete.size)
            return say(
              "detectDo",
              `An XN297 remote sends on channel ${[...incomplete].join(", ")}, but only the start of its packets arrived. ` +
                "Hold the remote closer and try again with only that channel ticked. If it still fails, it needs an nRF52840.",
              "bad",
            );
          return say(
            "detectDo",
            "Nothing recognised. Move the remote closer or try other channels. If it still fails, the packets are probably " +
              "too long or have no normal preamble, and need an nRF52840 (see the note at the top).",
            "bad",
          );
        }
        ({ format, rate } = found);
        cue("detectDo", "hold", "Found it! Keep holding", "A few more seconds.");
        sendChannels = await findSendChannels(found.channel);
        if (stopped) return say("detectDo", "Stopped.");
        say("detectDo", "Done. Let go of the key.", "good");
        formatReady();
      } finally {
        $("detectStop").hidden = true;
      }
    });

  $("detectStop").onclick = () => (stopped = true);

  $("manualRate").append(
    ...A.RATES.map((r) => {
      const option = document.createElement("option");
      option.value = r.id;
      option.textContent = r.label;
      return option;
    }),
  );

  $("manualUse").onclick = () => {
    const text = $("manualSync").value.replace(/[\s:,-]/g, "");
    if (!/^([0-9a-f]{2}){3,16}$/i.test(text)) return say("detectDo", "Enter 3 to 16 bytes in hex, for example B9 A1 99.", "bad");
    const start = A.toBits(A.parseHex(text));
    rate = Number($("manualRate").value);
    format =
      text.toUpperCase() === "710F55"
        ? null
        : { type: "raw", start, anchor: start.slice(0, 32), anchorAt: 0, count: 0 };
    if (!format) return say("detectDo", "That is the XN297 sync word: use Start above, it decodes XN297 by itself.", "bad");
    sendChannels = channels.filter((c) => c.use).map((c) => c.channel).slice(0, 3);
    say("detectDo", "");
    formatReady();
  };

  // ---------------------------------------------------------------- step 3: keys

  async function testSend(command, long) {
    const frames = A.testFrames(model, command, long, 1500).map((f) => `${f.hex}*${f.count}`);
    const settings = { rate: model.rate, interval: model.interval, channels: model.channels.join(",") };
    // The device accepts about 1 KB per request.
    const PART = 8;
    for (let i = 0; i < frames.length; i += PART) {
      const more = i + PART < frames.length;
      await call("send", {
        ...settings,
        frames: frames.slice(i, i + PART).join(","),
        first: i === 0 ? 1 : 0,
        more: more ? 1 : 0,
      });
    }
  }

  const canFinish = () => recordings.length > 0 && model !== null && !model.error;

  function testButton(label, name, command, long) {
    const button = document.createElement("button");
    button.textContent = label;
    button.onclick = () =>
      run(null, async () => {
        const what = `“${name}”${long ? " (long press)" : ""}`;
        say("testDo", `Sending ${what}…`);
        await testSend(command, long);
        say("testDo", `Sent ${what}. Did the lamp or fan react? If not, delete the key and record it again.`);
      });
    return button;
  }

  /** What was heard of a key, in words. The numbers of packets are only useful for debugging. */
  function describeRecording(r, command) {
    const presses = Math.min(SHORT_PRESSES, A.findPresses(A.decodeCaptures(format, r.short)).length);
    const long = A.decodeCaptures(format, r.hold).length > 0;
    if (!command) return "✗ not received clearly, record it again";
    return [
      presses === SHORT_PRESSES ? `✓ ${presses} short presses` : `⚠ ${presses} of ${SHORT_PRESSES} short presses`,
      long ? "✓ long press" : "⚠ no long press",
    ].join(", ");
  }

  /** Analyse the recordings again and list the keys, each with its test buttons. */
  function showKeys() {
    model = recordings.length ? A.build(format, rate, sendChannels, recordings) : null;
    $("keys").replaceChildren(
      ...recordings.map((r) => {
        const item = document.createElement("li");
        const command = model.error ? null : model.commands.find((c) => c.name === r.name);
        const text = document.createElement("div");
        const name = document.createElement("b");
        name.textContent = r.name;
        text.append(name, ` ${describeRecording(r, command)}`);
        const packets = (list) => A.decodeCaptures(format, list).length;
        text.title = `Packets received: ${packets(r.short)} short, ${packets(r.hold)} long`;
        const row = document.createElement("div");
        row.className = "row";
        if (command?.short) row.append(testButton("Test", r.name, command, false));
        if (command?.hold) row.append(testButton("Test long press", r.name, command, true));
        const remove = document.createElement("button");
        remove.textContent = "Delete";
        remove.onclick = () => {
          recordings = recordings.filter((other) => other !== r);
          showKeys();
          lockFrom(4);
        };
        row.append(remove);
        item.append(text, row);
        return item;
      }),
    );
    $("testHelp").hidden = !canFinish();
    $("finish").disabled = !canFinish();
  }

  const SHORT_PRESSES = 3;
  const HOLD_MS = 4000;
  const MIN_HOLD_MS = 2500; // shorter than this was not a long press
  const RELEASED_MS = 800; // silence after which the key counts as released
  const IDLE_MS = 12000; // give up when no key is pressed for this long

  /**
   * Record until `done(presses, quiet)` returns true or nothing is heard for IDLE_MS. `quiet` tells
   * whether the key is released. It is called several times a second, so it can also update the page.
   */
  async function recordPresses(ms, done) {
    const settings = A.listenSettings(format, rate);
    const captures = [];
    const packets = [];
    let heardAt = Date.now();
    await listen(sendChannels[0], settings.rate, settings.address, ms, (batch) => {
      captures.push(...batch);
      const fresh = A.decodeCaptures(format, batch);
      packets.push(...fresh);
      if (fresh.length) heardAt = Date.now();
      const silence = Date.now() - heardAt;
      return done(A.findPresses(packets), silence >= RELEASED_MS) || silence >= IDLE_MS;
    });
    return captures;
  }

  async function recordShort(name) {
    return recordPresses(60000, (presses, quiet) => {
      const left = Math.max(0, SHORT_PRESSES - presses.length);
      const dots = "●".repeat(SHORT_PRESSES - left) + "○".repeat(left);
      $("recordBar").value = (SHORT_PRESSES - left) / SHORT_PRESSES / 2;
      if (presses.length && !quiet) cue("recordDo", "release", "Let go", `${dots} ${left} left`);
      else if (left) cue("recordDo", "click", `Click “${name}” once`, `${dots} ${left} left`);
      return !left && quiet;
    });
  }

  async function recordHold(name) {
    // A key that sends nothing while it is held never gets long enough, so ask again only once.
    for (let attempt = 1; ; attempt++) {
      let held = 0;
      const captures = await recordPresses(30000, (presses, quiet) => {
        const press = presses[0];
        held = press ? press.to - press.from : 0;
        const left = Math.ceil((HOLD_MS - held) / 1000);
        $("recordBar").value = 0.5 + Math.min(1, held / HOLD_MS) / 2;
        if (!press) {
          const again = attempt > 1 ? "That was too short. " : "";
          cue("recordDo", "hold", `Hold “${name}”`, `${again}Don't let go until the countdown ends.`);
        } else if (left > 0) cue("recordDo", "hold", "Keep holding", `${left} s`);
        else cue("recordDo", "release", "Let go");
        return press && quiet;
      });
      if (held === 0 || held >= MIN_HOLD_MS || attempt === 2) return captures;
    }
  }

  $("record").onclick = () => {
    const name = $("keyName").value.trim();
    if (!name) return say("recordDo", "Enter a name for the key first.", "bad");
    return run("recordBar", async () => {
      lockFrom(4);
      say("testDo", "");
      const short = await recordShort(name);
      if (!A.decodeCaptures(format, short).length)
        return say("recordDo", "Nothing received. Move the remote closer and record this key again.", "bad");
      const hold = await recordHold(name);
      recordings = recordings.filter((r) => r.name !== name);
      recordings.push({ name, short, hold });
      showKeys();
      $("keyName").value = "";
      if (model.error) return say("recordDo", `“${name}” was heard, but: ${model.error}`, "bad");
      if (model.missing.includes(name))
        return say("recordDo", `“${name}” was not received clearly. Move the remote closer and record it again.`, "bad");
      say("recordDo", `“${name}” recorded. Test it below, or enter the next key.`, "good");
    });
  };

  // ---------------------------------------------------------------- step 4: YAML

  const REPOSITORY = "https://github.com/andy840119/esphome-nrf24-remote";

  function showYaml() {
    if (!model || model.error) return;
    const name = $("remoteName").value;
    const [purpose, product, brand] = [$("purpose").value, $("product").value, $("brand").value];
    const file = A.presetFile(model, purpose, product);
    const preset = A.toPreset(model, purpose, product, brand);
    $("yaml").value = A.toYaml(model, name, radio.id);
    $("presetName").textContent = file;
    $("presetYaml").value = preset;
    $("usageYaml").value = A.toPresetUsage(model, name, radio.id, file);
    // GitHub refuses very long addresses. A long preset has to be pasted there.
    let query = new URLSearchParams({ filename: file, value: preset });
    const fits = String(query).length < 6000;
    if (!fits) query = new URLSearchParams({ filename: file });
    $("propose").href = `${REPOSITORY}/new/main/remotes?${query}`;
    $("proposePaste").hidden = fits;
  }

  $("finish").onclick = () => {
    lockFrom(4);
    const notes = [];
    if (model.layout.sequence) notes.push(`a counter that changes every ${model.interval} ms`);
    if (model.layout.checksum) notes.push(`a ${model.layout.checksum.type} checksum`);
    let info = `Recognised ${model.commands.length} key(s)`;
    info += notes.length ? `, ${notes.join(" and ")}.` : ". No counter or checksum was recognised, so packets are replayed as recorded.";
    if (model.missing.length) info += ` No usable packets for: ${model.missing.join(", ")}.`;
    if (recordings.length < 2) info += " With only one key, the position of the key code is a guess.";
    $("resultInfo").textContent = info;
    showYaml();
    unlock(4);
    $("step4").scrollIntoView();
  };

  for (const id of ["remoteName", "purpose", "product", "brand"]) $(id).oninput = showYaml;
  for (const kind of document.getElementsByName("kind"))
    kind.onchange = () => {
      $("own").hidden = kind.value !== "own";
      $("preset").hidden = kind.value !== "preset";
    };

  run(null, async () => {
    radio = await call("info");
    $("radio").textContent = `Radio: ${radio.chip}${radio.id ? ` (${radio.id})` : ""}`;
    if (!radio.ready) throw new Error("The radio module was not found. Check its wiring and power.");
  });

  for (const button of document.querySelectorAll("[data-copy]"))
    button.onclick = () => {
      // The page is served over plain HTTP, where navigator.clipboard is not available.
      $(button.dataset.copy).select();
      const done = document.execCommand("copy");
      button.nextElementSibling.textContent = done ? "Copied" : "Select the text and copy it yourself";
    };
})();
