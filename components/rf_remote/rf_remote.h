#pragma once

#include <cstdint>
#include <functional>
#include <string>
#include <vector>

#include "esphome/core/automation.h"
#include "esphome/core/component.h"
#include "esphome/core/preferences.h"
#include "rf_radio.h"

namespace esphome::rf_remote {

enum class Framing : uint8_t {
  XN297 = 0,
  RAW = 1,
};

enum class ChecksumType : uint8_t {
  NONE = 0,
  SUM8 = 1,
  XOR8 = 2,
};

/// One phase of a command: `code` sent for `frames` frames, or until the hold ends.
struct Phase {
  bool enabled{false};
  std::vector<uint8_t> code;
  uint16_t frames{0};
};

/// A key (short press) uses only `start`. A hold key uses any of start / loop / end.
struct Command {
  std::string id;
  bool hold{false};
  Phase start;
  Phase loop;
  Phase end;
};

/// Bytes after the radio's own sync pattern, as built for one frame.
struct Packet {
  uint8_t data[32];
  uint8_t len{0};
};

class RfRemote : public Component {
 public:
  void setup() override;
  void dump_config() override;
  float get_setup_priority() const override { return setup_priority::DATA; }

  // Configuration (called from generated code).
  void set_radio(RfRadio *radio) { this->radio_ = radio; }
  void set_framing(Framing framing) { this->framing_ = framing; }
  void set_address(const std::vector<uint8_t> &address) { this->address_ = address; }
  void set_data_rate(DataRate rate) { this->data_rate_ = rate; }
  void set_channels(const std::vector<uint8_t> &channels) { this->channels_ = channels; }
  void set_scrambled(bool scrambled) { this->scrambled_ = scrambled; }
  void set_payload_template(const std::vector<uint8_t> &payload) { this->payload_ = payload; }
  void set_sync(const std::vector<uint8_t> &sync) { this->sync_ = sync; }
  void set_code_index(int index) { this->code_index_ = index; }
  void set_seq_index(int index) { this->seq_index_ = index; }
  void set_sum_index(int index) { this->sum_index_ = index; }
  void set_frame_interval(uint32_t ms) { this->frame_interval_ms_ = ms; }
  void set_seq(uint8_t start, uint8_t step, bool persist) {
    this->seq_ = start;
    this->seq_step_ = step;
    this->seq_persist_ = persist;
  }
  void set_checksum(ChecksumType type, uint8_t from, uint8_t to) {
    this->checksum_type_ = type;
    this->checksum_from_ = from;
    this->checksum_to_ = to;
  }
  void set_max_hold(uint32_t ms) { this->max_hold_ms_ = ms; }
  void set_persist_key(uint32_t key) { this->persist_key_ = key; }
  void add_key(const char *id, const std::vector<uint8_t> &code, uint16_t frames);
  /// An empty code means the hold key does not have that phase.
  void add_hold_key(const char *id, const std::vector<uint8_t> &start_code, uint16_t start_frames,
                    const std::vector<uint8_t> &loop_code, const std::vector<uint8_t> &end_code, uint16_t end_frames);

  /// Queue a command. `duration_ms` is how long a hold key is held (ignored for keys).
  /// `done` is called when the command has been sent (or dropped).
  void send(const std::string &command, uint32_t duration_ms, std::function<void()> &&done = nullptr);

  // Used by SendJob.
  const Command *find_command(const std::string &id) const;
  void build_packet(const std::vector<uint8_t> &code, Packet &out) const;
  void advance_seq() { this->seq_ = static_cast<uint8_t>(this->seq_ + this->seq_step_); }
  void save_seq();
  DataRate get_data_rate() const { return this->data_rate_; }
  const std::vector<uint8_t> &get_channels() const { return this->channels_; }
  uint32_t get_frame_interval() const { return this->frame_interval_ms_; }

 protected:
  RfRadio *radio_{nullptr};
  Framing framing_{Framing::XN297};
  std::vector<uint8_t> address_;
  std::vector<uint8_t> sync_;  // raw framing only
  DataRate data_rate_{DataRate::RATE_1MBPS};
  std::vector<uint8_t> channels_;
  bool scrambled_{true};

  std::vector<uint8_t> payload_;
  int code_index_{-1};
  int seq_index_{-1};
  int sum_index_{-1};
  uint32_t frame_interval_ms_{90};

  uint8_t seq_{0};
  uint8_t seq_step_{1};
  bool seq_persist_{false};
  uint32_t persist_key_{0};
  ESPPreferenceObject seq_pref_;

  ChecksumType checksum_type_{ChecksumType::NONE};
  uint8_t checksum_from_{0};
  uint8_t checksum_to_{0};

  uint32_t max_hold_ms_{10000};
  std::vector<Command> commands_;
};

/// `rf_remote.send` action. Continues with the next action once the command has been sent.
template<typename... Ts> class SendAction : public Action<Ts...>, public Parented<RfRemote> {
 public:
  TEMPLATABLE_VALUE(std::string, command)
  TEMPLATABLE_VALUE(uint32_t, duration)

  void play_complex(const Ts &...x) override {
    this->num_running_++;
    // Arguments are captured by value: the callback runs later, from the radio's loop().
    auto next = [this, x...]() mutable { this->play_next_(x...); };
    this->parent_->send(this->command_.value(x...), this->duration_.value(x...), std::move(next));
  }

  void play(const Ts &...x) override { /* see play_complex */
  }
};

}  // namespace esphome::rf_remote
