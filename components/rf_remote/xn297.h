#pragma once

// XN297 normal-mode (non-enhanced) packet encoder.
// Ported from https://github.com/andy840119/UEV250-xn297-sniffer, which is based on
// DIY-Multiprotocol-TX-Module (XN297_EMU.ino, XN297Dump_nrf24l01.ino), GPLv3.

#include <cstdint>

namespace esphome::rf_remote::xn297 {

/// XN297 sync word that precedes address and payload on the air.
static constexpr uint8_t SYNC[3] = {0x71, 0x0F, 0x55};

/// Encode the on-air bytes that follow the sync word: address (sent last byte first),
/// bit-reversed payload, optional scrambling, and the XN297 CRC16.
/// `addr` is given as the XN297 address register holds it, e.g. CC CC CC CC CC.
/// Writes addr_len + len + 2 bytes to `out` and returns that number.
int encode(const uint8_t *addr, uint8_t addr_len, const uint8_t *payload, uint8_t len, bool scrambled,
           uint8_t *out);

}  // namespace esphome::rf_remote::xn297
