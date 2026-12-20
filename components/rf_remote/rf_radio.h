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

  /// Prepare for a job: set the data rate. Called before the first transmit() of a job.
  virtual bool begin_tx(DataRate rate) = 0;
  /// Send one packet on `channel` (2400 + channel MHz). The radio sends its own preamble and a
  /// 0x55 0x55 0x55 sync pattern, then `data`. Blocking, well under a millisecond.
  virtual bool transmit(uint8_t channel, const uint8_t *data, uint8_t len) = 0;
  /// Called after the last transmit() of a job.
  virtual void end_tx() {}
  /// Largest `data` length transmit() accepts.
  virtual uint8_t max_packet_size() const = 0;

 protected:
  static constexpr size_t MAX_QUEUE = 16;

  std::deque<std::unique_ptr<RadioJob>> queue_;
  std::unique_ptr<RadioJob> current_;
  HighFrequencyLoopRequester high_freq_;
};

}  // namespace esphome::rf_remote
