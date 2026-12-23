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
| Long carrier instead of a preamble (UEV250) | Not supported | Yes |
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
