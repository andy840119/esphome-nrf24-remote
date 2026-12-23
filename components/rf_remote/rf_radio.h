#pragma once

#include <cstdint>
#include <deque>
#include <memory>

#include "esphome/core/component.h"
#include "esphome/core/helpers.h"

namespace esphome::rf_remote {

enum class DataRate : uint8_t {
  RATE_250KBPS = 0,
  RATE_1MBPS = 1,
  RATE_2MBPS = 2,
};

/// What to listen for. `address` is in on-air order, `address_len` is 2 to 5 bytes.
struct RxConfig {
  DataRate rate{DataRate::RATE_1MBPS};
  uint8_t channel{0};
  uint8_t address[5]{};
  uint8_t address_len{3};
};

class RfRadio;

/// A unit of work for the radio, usually one command of one remote.
/// The radio calls run() from its loop() until it returns false, so a job must only
/// send for a short time slice per call and never block the main loop.
class RadioJob {
 public:
  virtual ~RadioJob() = default;
  /// Send packets for a short time slice. Return false when the job is finished.
  virtual bool run(RfRadio *radio, uint32_t now) = 0;
  /// Called exactly once when the job is finished or dropped.
  virtual void finish() {}
};

/// Base class for radio modules (rf_remote_nrf24, later other chip families).
/// Owns the transmit queue, so commands from several remotes never overlap.
class RfRadio : public Component {
 public:
  void loop() override;
  float get_setup_priority() const override { return setup_priority::HARDWARE; }

  /// Queue a job. If the radio is not usable or the queue is full, the job is finished at once.
  void enqueue(std::unique_ptr<RadioJob> job);

  /// Name of the radio chip, as shown to the user.
  virtual const char *chip_name() const = 0;

  /// Prepare for a job: set the data rate. Called before the first transmit() of a job.
  virtual bool begin_tx(DataRate rate) = 0;
  /// Send one packet on `channel` (2400 + channel MHz). The radio sends its own preamble and a
  /// 0x55 0x55 0x55 sync pattern, then `data`. Blocking, well under a millisecond.
  virtual bool transmit(uint8_t channel, const uint8_t *data, uint8_t len) = 0;
  /// Called after the last transmit() of a job.
  virtual void end_tx() {}
  /// Largest `data` length transmit() accepts.
  virtual uint8_t max_packet_size() const = 0;

  // Receiving is optional and only used by rf_remote_learner, from inside a RadioJob. A job that
  // used any of these must call stop_rx() before it returns false.

  /// Bytes received after the address for every packet.
  static constexpr uint8_t RX_SIZE = 32;
  /// Start receiving with no CRC check. Returns false if this radio cannot receive.
  virtual bool start_rx(const RxConfig &config) { return false; }
  /// Copy the next received packet (RX_SIZE bytes) to `data`. Returns false if there is none.
  virtual bool read_rx(uint8_t *data) { return false; }
  /// True if there is a strong signal on `channel` right now. Blocking, about 0.25 ms.
  virtual bool detect_signal(uint8_t channel) { return false; }
  /// Back to transmit mode.
  virtual void stop_rx() {}

 protected:
  static constexpr size_t MAX_QUEUE = 16;

  std::deque<std::unique_ptr<RadioJob>> queue_;
  std::unique_ptr<RadioJob> current_;
  HighFrequencyLoopRequester high_freq_;
};

}  // namespace esphome::rf_remote
