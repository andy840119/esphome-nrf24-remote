#pragma once

#include <cstdint>
#include <memory>
#include <vector>

#include "esphome/components/rf_remote/rf_radio.h"
#include "esphome/components/web_server_base/web_server_base.h"
#include "esphome/core/component.h"
#include "esphome/core/helpers.h"

namespace esphome::rf_remote_learner {

static constexpr uint8_t CHANNEL_COUNT = 126;

/// One received packet, as handed to the page.
struct Capture {
  uint32_t ms;
  uint8_t data[rf_remote::RfRadio::RX_SIZE];
};

/// One frame of a test transmission: `data` repeated on every channel for `count` intervals.
struct TestFrame {
  uint8_t data[32];
  uint8_t len;
  uint16_t count;
};

/// Serves the capture page at /learn and the few radio operations it needs. All the analysis
/// (finding the sync word, decoding, writing YAML) is done by the page, not here.
///
/// Requests arrive on the web server's task. They only touch the fields guarded by `lock_` and
/// hand the work to the main loop, where it runs as a RadioJob, so it never overlaps a command.
class RfRemoteLearner : public Component, public AsyncWebHandler {
 public:
  explicit RfRemoteLearner(web_server_base::WebServerBase *base) : base_(base) {}

  void setup() override;
  void dump_config() override;
  float get_setup_priority() const override;

  void set_radio(rf_remote::RfRadio *radio) { this->radio_ = radio; }
  /// The id of the radio in the configuration, if it has one.
  void set_radio_id(const char *id) { this->radio_id_ = id; }
  void set_page(const uint8_t *page, size_t size) {
    this->page_ = page;
    this->page_size_ = size;
  }

  // NOLINTNEXTLINE(readability-identifier-naming)
  bool canHandle(AsyncWebServerRequest *request) const override;
  // NOLINTNEXTLINE(readability-identifier-naming)
  void handleRequest(AsyncWebServerRequest *request) override;

  // Used by the jobs, on the main loop.
  bool is_current(uint32_t id);
  void add_capture(const uint8_t *data);
  void add_scan(const uint8_t *hits, uint8_t first, uint8_t count, bool sweep_done);
  void job_finished(uint32_t id);

 protected:
  static constexpr size_t MAX_CAPTURES = 192;
  static constexpr size_t MAX_PER_RESPONSE = 64;
  static constexpr size_t MAX_TEST_FRAMES = 128;
  static constexpr uint32_t MAX_JOB_MS = 60000;

  void handle_info_(AsyncWebServerRequest *request);
  void handle_poll_(AsyncWebServerRequest *request);
  void handle_scan_result_(AsyncWebServerRequest *request);
  void handle_scan_(AsyncWebServerRequest *request);
  void handle_listen_(AsyncWebServerRequest *request);
  void handle_send_(AsyncWebServerRequest *request);
  /// Make a new job the current one; the running one stops at its next time slice.
  uint32_t begin_job_();
  void start_job_(std::unique_ptr<rf_remote::RadioJob> job);
  void send_started_(AsyncWebServerRequest *request);

  web_server_base::WebServerBase *base_;
  rf_remote::RfRadio *radio_{nullptr};
  const char *radio_id_{""};
  const uint8_t *page_{nullptr};
  size_t page_size_{0};

  Mutex lock_;
  uint32_t job_id_{0};
  bool busy_{false};
  std::vector<Capture> captures_;  // ring buffer, allocated on first use
  uint32_t capture_total_{0};      // packets stored since boot; the next one gets this number
  uint16_t scan_hits_[CHANNEL_COUNT]{};
  uint16_t scan_sweeps_{0};
  std::vector<TestFrame> test_frames_;  // collected over several requests
};

}  // namespace esphome::rf_remote_learner
