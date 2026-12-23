# Capture page

`rf_remote_learner:` adds a page at `/learn` that captures a remote with the nRF24 and suggests its
YAML. It is off unless the block is in the configuration.

**Status:** a real UEV250 was
captured correctly with an nRF24 (address, prefix, counter, checksum and key codes match the nRF52840
capture). Other remotes are tested in simulation only.

## Which remotes it can capture

| Remote | Capture page | nRF52840 sniffer |
|---|---|---|
| Packets up to 32 bytes, normal `0101` preamble, 1 or 2 Mbps | Yes | Yes |
| Same, at 250 kbps | Yes, with an nRF24L01**+** | No (the nRF52840 has no 250 kbps mode) |
| XN297 at 1 Mbps after a long carrier (UEV250) | Experimental, see below | Yes |
| Packets longer than 32 bytes | No (nRF24 limit) | Yes |
| Rolling codes, encryption, Bluetooth, Zigbee | No | No |

## Steps

1. **Remote.** The list is the file names in `remotes/` on GitHub. With a preset the page listens on its
   channels, asks for one key that has a long press, and compares: payload length, constant bytes,
   checksum and key code have to fit. What is left are the address (or `sync`) and `payload_prefix` of
   this remote. Steps 2 and 3 are skipped, step 4 only tests, and step 5 only gives the YAML that uses the
   preset. A preset that is wrong or incomplete should be fixed in `remotes/`, so there is no other output.

   Without a preset, the chip only decides which formats step 3 tries: XN297, the unknown format, or
   both. After step 3 and after each recorded key, the page compares what it heard with the presets of
   that format and offers the one that fits.
2. **Channel.** The nRF24 only reports "stronger than about -64 dBm" (one bit), so the page counts how
   often each of the 126 channels is busy, first idle and then with a key held, and ranks the difference.
   Wi-Fi is mostly in both and cancels out, but not always, so the ranking is only a first guess. The
   remote has to be close. If the channel is known, the scan can be skipped.
3. **Data rate and prefix.** On each ticked channel and rate it first listens for the XN297 sync word and
   checks the CRC. If that finds nothing, it listens for XN297 on every channel from 0 to 83, whatever
   the scan said. If only the start of XN297 packets arrives, it stops and says so instead of guessing.
   If there is no XN297 at all, it uses the known nRF24 trick of a 2-byte address (`00 55` or
   `00 AA`) that matches the preamble of any packet. Most of what arrives is noise, but only a real
   remote repeats the same 32 bits; the common part around them is the prefix. Patterns close to `0101`
   are skipped, because a carrier without data looks like that.
4. **Keys.** Three short presses and one long press of 4 seconds per key, counted down as they arrive. One
   long press is enough, because the remote repeats its packet many times during it. Raw packets that were seen only once count
   as damaged. The packet length is where repeats stop agreeing.
   Each key can be sent as a test right away, before going on to the YAML.
5. **YAML.** Bytes that never change stay as they are. A byte that counts up during the long press is
   `{seq}`, a byte that is the sum or XOR of the ones before it is `{sum}`, and the rest is `{code}`.
   If that does not fit, all changing bytes become one long code and the packets are replayed as
   recorded. A press packet followed by a release packet becomes a hold key with `loop` and `end`.

   The YAML comes in two kinds: one block for the user's own configuration, or a preset for
   [`remotes/`](../remotes/) plus an example that uses it. In the preset, the address (or `sync`) and the
   bytes before the first `{code}`, `{seq}` or `{sum}` are variables. One remote is not enough to know
   which of those bytes are the same for the whole model, so all of them are left to the user. Constant
   bytes after the key code stay in the preset.

   If no checksum was recognised, the recorded codes may contain one that depends on the prefix. Such a
   preset may only work for the remote it was captured from; its header says so.

## Long carrier: receiving in sections (experimental)

The UEV250 packet is only 20 bytes, but a long carrier comes before it instead of `0101`, so a 1 Mbps
receiver never locks. Received at 2 Mbps the carrier looks like `0101` and every bit arrives twice, which
makes 40 bytes: more than the nRF24 can store.

The nRF24 starts storing after its address, and any known part of the packet can be the address:

1. The doubled end of the sync word is the address. The 32 bytes hold the first 16 bytes of the packet,
   enough to see how it starts, but not the whole CRC.
2. The doubled end of that known start (5 bytes, or more for long payloads) is the address. The 32 bytes
   now reach the end of the packet. Known start plus received rest is the whole packet, and the CRC
   covers both.

This works in simulation, and the page captured a real UEV250 with an nRF24. No other remote of this kind
has been tried.

## Decisions

- **The analysis runs in the browser** (`analysis.js`). The device only scans, receives and sends. This
  keeps the firmware small and lets the analysis be tested on a computer:
  `node tests/learner/test_analysis.js` and `node tests/learner/test_presets.js`.
- **The browser reads the presets from GitHub** (`api.github.com` for the list, 60 requests per hour without
  login; `raw.githubusercontent.com` for the files). The device needs no internet and no update for new
  presets. If GitHub cannot be reached, the page works without the list.
- **`presets.js` reads only the YAML that presets use** and refuses the rest, instead of shipping a full
  YAML library in the firmware. `test_presets.js` checks that every file in `remotes/` can be read.
- For a preset of `raw` framing the key codes need at least 3 bytes. Shorter ones cannot be found reliably
  in a packet whose start is unknown, so such a remote has to be recorded.
- **Radio work runs as a `RadioJob`** in the normal queue, so it never overlaps a command. Commands sent
  from Home Assistant wait until the current capture step ends (60 seconds at most).
- **`raw` framing and multi-byte codes** were added to `rf_remote` because captured remotes often have
  an unknown format. Without them the page could only describe XN297 remotes.
- A counter that the receiver checks cannot be recognised from a recording. If the test in step 4 works
  once and then stops working, the remote probably uses one.
- The page uses the web server ESPHome already has (`web_server_base`), including its login if
  `web_server: auth:` is set.
