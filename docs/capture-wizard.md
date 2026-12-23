# Capture page

`rf_remote_learner:` adds a page at `/learn` that captures a remote with the nRF24 and suggests its
YAML. It is off unless the block is in the configuration.

**Status:** the analysis is tested with simulated remotes only. Receiving with a real nRF24 and a real
remote is not verified yet.

## Which remotes it can capture

| Remote | Capture page | nRF52840 sniffer |
|---|---|---|
| Packets up to 32 bytes, normal `0101` preamble, 1 or 2 Mbps | Yes | Yes |
| Same, at 250 kbps | Yes, with an nRF24L01**+** | No (the nRF52840 has no 250 kbps mode) |
| XN297 at 1 Mbps after a long carrier (UEV250) | Experimental, see below | Yes |
| Packets longer than 32 bytes | No (nRF24 limit) | Yes |
| Rolling codes, encryption, Bluetooth, Zigbee | No | No |

## Steps

1. **Channel.** The nRF24 only reports "stronger than about -64 dBm" (one bit), so the page counts how
   often each of the 126 channels is busy, first idle and then with a key held, and ranks the difference.
   Wi-Fi is mostly in both and cancels out. This is why the remote has to be close.
2. **Data rate and prefix.** On each ticked channel and rate it first listens for the XN297 sync word and
   checks the CRC. If that finds nothing, it uses the known nRF24 trick of a 2-byte address (`00 55` or
   `00 AA`) that matches the preamble of any packet. Most of what arrives is noise, but only a real
   remote repeats the same 32 bits; the common part around them is the prefix.
3. **Keys.** Three short presses and one long press per key. Raw packets that were seen only once count
   as damaged. The packet length is where repeats stop agreeing.
4. **YAML.** Bytes that never change stay as they are. A byte that counts up during the long press is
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

This works in simulation. Whether a real nRF24 locks after the carrier is the open question.

## Decisions

- **The analysis runs in the browser** (`analysis.js`). The device only scans, receives and sends. This
  keeps the firmware small and lets the analysis be tested on a computer:
  `node tests/learner/test_analysis.js`.
- **Radio work runs as a `RadioJob`** in the normal queue, so it never overlaps a command. Commands sent
  from Home Assistant wait until the current capture step ends (60 seconds at most).
- **`raw` framing and multi-byte codes** were added to `rf_remote` because captured remotes often have
  an unknown format. Without them the page could only describe XN297 remotes.
- A counter that the receiver checks cannot be recognised from a recording. If the test in step 4 works
  once and then stops working, the remote probably uses one.
- The page uses the web server ESPHome already has (`web_server_base`), including its login if
  `web_server: auth:` is set.
