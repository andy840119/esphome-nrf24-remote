#include "rf_remote_learner.h"

#include <algorithm>
#include <cinttypes>
#include <cstdlib>
#include <cstring>

#include "esphome/core/hal.h"
#include "esphome/core/log.h"

namespace esphome::rf_remote_learner {

static const char *const TAG = "rf_remote_learner";
static constexpr uint32_t SLICE_US = 3000;

namespace {

using rf_remote::DataRate;
using rf_remote::RadioJob;
using rf_remote::RfRadio;

class ScanJob : public RadioJob {
 public:
  ScanJob(RfRemoteLearner *parent, uint32_t id, uint32_t duration_ms)
      : parent_(parent), id_(id), duration_ms_(duration_ms) {}

  bool run(RfRadio *radio, uint32_t now) override {
    if (!this->started_) {
      this->started_ = true;
      this->start_ms_ = now;
    }
    if (now - this->start_ms_ >= this->duration_ms_ || !this->parent_->is_current(this->id_)) {
      radio->stop_rx();
      return false;
    }
    uint8_t hits[CHANNEL_COUNT];
    const uint8_t first = this->channel_;
    uint8_t count = 0;
    const uint32_t slice_start = micros();
    while (this->channel_ < CHANNEL_COUNT && micros() - slice_start < SLICE_US)
      hits[count++] = radio->detect_signal(this->channel_++);
    const bool sweep_done = this->channel_ >= CHANNEL_COUNT;
    if (sweep_done)
      this->channel_ = 0;
    this->parent_->add_scan(hits, first, count, sweep_done);
    return true;
  }
  void finish() override { this->parent_->job_finished(this->id_); }

 protected:
  RfRemoteLearner *parent_;
  uint32_t id_;
  uint32_t duration_ms_;
  uint32_t start_ms_{0};
  uint8_t channel_{0};
  bool started_{false};
};

class ListenJob : public RadioJob {
 public:
  ListenJob(RfRemoteLearner *parent, uint32_t id, uint32_t duration_ms, const rf_remote::RxConfig &config)
      : parent_(parent), id_(id), duration_ms_(duration_ms), config_(config) {}

  bool run(RfRadio *radio, uint32_t now) override {
    if (!this->started_) {
      this->started_ = true;
      this->start_ms_ = now;
      if (!radio->start_rx(this->config_)) {
        ESP_LOGE(TAG, "This radio cannot receive");
        radio->stop_rx();
        return false;
      }
    }
    uint8_t data[RfRadio::RX_SIZE];
    for (int i = 0; i < 6 && radio->read_rx(data); i++)
      this->parent_->add_capture(data);
    if (now - this->start_ms_ >= this->duration_ms_ || !this->parent_->is_current(this->id_)) {
      radio->stop_rx();
      return false;
    }
    return true;
  }
  void finish() override { this->parent_->job_finished(this->id_); }

 protected:
  RfRemoteLearner *parent_;
  uint32_t id_;
  uint32_t duration_ms_;
  rf_remote::RxConfig config_;
  uint32_t start_ms_{0};
  bool started_{false};
};

class TestSendJob : public RadioJob {
 public:
  TestSendJob(RfRemoteLearner *parent, uint32_t id, DataRate rate, uint32_t interval_ms, std::vector<uint8_t> channels,
              std::vector<TestFrame> frames)
      : parent_(parent),
        id_(id),
        rate_(rate),
        interval_ms_(interval_ms),
        channels_(std::move(channels)),
        frames_(std::move(frames)) {}

  bool run(RfRadio *radio, uint32_t now) override {
    if (!this->started_) {
      this->started_ = true;
      this->frame_start_ = now;
      radio->begin_tx(this->rate_);
    }
    if (this->index_ >= this->frames_.size() || !this->parent_->is_current(this->id_))
      return false;
    const TestFrame &frame = this->frames_[this->index_];
    const uint32_t frame_ms = this->interval_ms_ * frame.count;
    const uint32_t slice_start = micros();
    do {
      radio->transmit(this->channels_[this->channel_index_], frame.data, frame.len);
      this->channel_index_ = (this->channel_index_ + 1) % this->channels_.size();
    } while (micros() - slice_start < SLICE_US && millis() - this->frame_start_ < frame_ms);
    if (millis() - this->frame_start_ >= frame_ms) {
      this->index_++;
      this->frame_start_ = millis();
    }
    return true;
  }
  void finish() override { this->parent_->job_finished(this->id_); }

 protected:
  RfRemoteLearner *parent_;
  uint32_t id_;
  DataRate rate_;
  uint32_t interval_ms_;
  std::vector<uint8_t> channels_;
  std::vector<TestFrame> frames_;
  size_t index_{0};
  size_t channel_index_{0};
  uint32_t frame_start_{0};
  bool started_{false};
};

/// Read a number from a form field. Returns false if it is missing, malformed or out of range.
bool get_number(AsyncWebServerRequest *request, const char *name, uint32_t min, uint32_t max, uint32_t *out) {
  const std::string text = request->arg(name);
  if (text.empty() || text.size() > 9 || text.find_first_not_of("0123456789") != std::string::npos)
    return false;
  *out = strtoul(text.c_str(), nullptr, 10);
  return *out >= min && *out <= max;
}

void append_hex(std::string &out, const uint8_t *data, size_t len) {
  static const char DIGITS[] = "0123456789ABCDEF";
  for (size_t i = 0; i < len; i++) {
    out += DIGITS[data[i] >> 4];
    out += DIGITS[data[i] & 0x0F];
  }
}

void bad_request(AsyncWebServerRequest *request, const char *message) {
  request->send(400, "text/plain", message);
}

}  // namespace

// ---------------------------------------------------------------- setup

void RfRemoteLearner::setup() {
  this->base_->init();
  this->base_->add_handler(this);
}

float RfRemoteLearner::get_setup_priority() const { return setup_priority::WIFI - 1.0f; }

void RfRemoteLearner::dump_config() {
  ESP_LOGCONFIG(TAG, "Remote capture page: http://<this device>:%u/learn", this->base_->get_port());
  ESP_LOGCONFIG(TAG, "  Radio: %s %s", this->radio_->chip_name(), this->radio_id_);
  ESP_LOGW(TAG, "  Remove rf_remote_learner when you are done: anyone on your network can open this page");
}

// ---------------------------------------------------------------- called by the jobs

bool RfRemoteLearner::is_current(uint32_t id) {
  LockGuard guard(this->lock_);
  return this->job_id_ == id;
}

void RfRemoteLearner::add_capture(const uint8_t *data) {
  const uint32_t now = millis();
  LockGuard guard(this->lock_);
  Capture &c = this->captures_[this->capture_total_ % MAX_CAPTURES];
  c.ms = now;
  std::memcpy(c.data, data, sizeof(c.data));
  this->capture_total_++;
}

void RfRemoteLearner::add_scan(const uint8_t *hits, uint8_t first, uint8_t count, bool sweep_done) {
  LockGuard guard(this->lock_);
  for (uint8_t i = 0; i < count; i++)
    this->scan_hits_[first + i] += hits[i];
  if (sweep_done)
    this->scan_sweeps_++;
}

void RfRemoteLearner::job_finished(uint32_t id) {
  LockGuard guard(this->lock_);
  if (this->job_id_ == id)
    this->busy_ = false;
}

// ---------------------------------------------------------------- web requests

uint32_t RfRemoteLearner::begin_job_() {
  LockGuard guard(this->lock_);
  this->busy_ = true;
  return ++this->job_id_;
}

void RfRemoteLearner::start_job_(std::unique_ptr<rf_remote::RadioJob> job) {
  // std::function needs a copyable capture, so pass a raw pointer and take it back on the main loop.
  auto *raw = job.release();
  this->defer([this, raw]() { this->radio_->enqueue(std::unique_ptr<rf_remote::RadioJob>(raw)); });
}

void RfRemoteLearner::send_started_(AsyncWebServerRequest *request) {
  char buf[32];
  {
    LockGuard guard(this->lock_);
    snprintf(buf, sizeof(buf), "{\"next\":%" PRIu32 "}", this->capture_total_);
  }
  request->send(200, "application/json", buf);
}

bool RfRemoteLearner::canHandle(AsyncWebServerRequest *request) const {
  char buf[AsyncWebServerRequest::URL_BUF_SIZE];
  StringRef url = request->url_to(buf);
  return url == "/learn" || strncmp(url.c_str(), "/learn/", 7) == 0;
}

void RfRemoteLearner::handleRequest(AsyncWebServerRequest *request) {
  char buf[AsyncWebServerRequest::URL_BUF_SIZE];
  StringRef url = request->url_to(buf);
  const bool post = request->method() == HTTP_POST;
  if (!post && (url == "/learn" || url == "/learn/")) {
    auto *response = request->beginResponse(200, "text/html", this->page_, this->page_size_);
    response->addHeader("Content-Encoding", "gzip");
    response->addHeader("Cache-Control", "no-cache");
    request->send(response);
  } else if (!post && url == "/learn/api/info") {
    this->handle_info_(request);
  } else if (!post && url == "/learn/api/packets") {
    this->handle_poll_(request);
  } else if (!post && url == "/learn/api/scan") {
    this->handle_scan_result_(request);
  } else if (post && this->radio_->is_failed()) {
    request->send(503, "text/plain", "The radio module was not found. Check its wiring and power.");
  } else if (post && url == "/learn/api/scan") {
    this->handle_scan_(request);
  } else if (post && url == "/learn/api/listen") {
    this->handle_listen_(request);
  } else if (post && url == "/learn/api/send") {
    this->handle_send_(request);
  } else {
    request->send(404, "text/plain", "Not found");
  }
}

void RfRemoteLearner::handle_info_(AsyncWebServerRequest *request) {
  std::string out = "{\"chip\":\"";
  out += this->radio_->chip_name();
  out += "\",\"id\":\"";
  out += this->radio_id_;
  out += "\",\"ready\":";
  out += this->radio_->is_failed() ? "false}" : "true}";
  request->send(request->beginResponse(200, "application/json", out));
}

void RfRemoteLearner::handle_scan_(AsyncWebServerRequest *request) {
  uint32_t ms;
  if (!get_number(request, "ms", 100, MAX_JOB_MS, &ms))
    return bad_request(request, "Bad ms");
  const uint32_t id = this->begin_job_();
  {
    LockGuard guard(this->lock_);
    std::fill(std::begin(this->scan_hits_), std::end(this->scan_hits_), 0);
    this->scan_sweeps_ = 0;
  }
  this->start_job_(std::make_unique<ScanJob>(this, id, ms));
  this->send_started_(request);
}

void RfRemoteLearner::handle_scan_result_(AsyncWebServerRequest *request) {
  std::string out;
  out.reserve(700);
  {
    LockGuard guard(this->lock_);
    out += "{\"busy\":";
    out += this->busy_ ? "true" : "false";
    out += ",\"sweeps\":" + std::to_string(this->scan_sweeps_) + ",\"hits\":[";
    for (uint8_t i = 0; i < CHANNEL_COUNT; i++) {
      if (i > 0)
        out += ',';
      out += std::to_string(this->scan_hits_[i]);
    }
  }
  out += "]}";
  request->send(request->beginResponse(200, "application/json", out));
}

void RfRemoteLearner::handle_listen_(AsyncWebServerRequest *request) {
  uint32_t ms, rate, channel;
  if (!get_number(request, "ms", 50, MAX_JOB_MS, &ms) || !get_number(request, "rate", 0, 2, &rate) ||
      !get_number(request, "channel", 0, CHANNEL_COUNT - 1, &channel))
    return bad_request(request, "Bad ms, rate or channel");
  const std::string address = request->arg("address");
  rf_remote::RxConfig config;
  config.rate = static_cast<DataRate>(rate);
  config.channel = channel;
  config.address_len = address.size() / 2;
  if (address.size() % 2 != 0 || address.size() < 4 || address.size() > 10 ||
      !parse_hex(address, config.address, config.address_len))
    return bad_request(request, "Bad address");
  {
    LockGuard guard(this->lock_);
    if (this->captures_.empty())
      this->captures_.resize(MAX_CAPTURES);
  }
  const uint32_t id = this->begin_job_();
  this->send_started_(request);
  this->start_job_(std::make_unique<ListenJob>(this, id, ms, config));
}

void RfRemoteLearner::handle_poll_(AsyncWebServerRequest *request) {
  uint32_t since;
  if (!get_number(request, "since", 0, 999999999, &since))
    return bad_request(request, "Bad since");
  // Copy under the lock, build the text after it, so the main loop never waits for long.
  std::vector<Capture> packets;
  packets.reserve(MAX_PER_RESPONSE);
  uint32_t dropped = 0;
  bool busy, more;
  {
    LockGuard guard(this->lock_);
    const uint32_t oldest = this->capture_total_ > MAX_CAPTURES ? this->capture_total_ - MAX_CAPTURES : 0;
    if (since < oldest) {
      dropped = oldest - since;
      since = oldest;
    }
    while (since < this->capture_total_ && packets.size() < MAX_PER_RESPONSE)
      packets.push_back(this->captures_[since++ % MAX_CAPTURES]);
    busy = this->busy_;
    more = since < this->capture_total_;
  }
  std::string out;
  out.reserve(80 + packets.size() * 82);
  out += "{\"busy\":";
  out += busy || more ? "true" : "false";
  out += ",\"next\":" + std::to_string(since) + ",\"dropped\":" + std::to_string(dropped) + ",\"packets\":[";
  for (size_t i = 0; i < packets.size(); i++) {
    if (i > 0)
      out += ',';
    out += '[' + std::to_string(packets[i].ms) + ",\"";
    append_hex(out, packets[i].data, sizeof(packets[i].data));
    out += "\"]";
  }
  out += "]}";
  request->send(request->beginResponse(200, "application/json", out));
}

/// frames = "HEX*count,HEX*count". A long command does not fit in one request, so the page sends
/// it in parts: `first=1` starts a new list, and the part without `more=1` starts the transmission.
void RfRemoteLearner::handle_send_(AsyncWebServerRequest *request) {
  std::vector<TestFrame> parsed;
  const std::string text = request->arg("frames");
  for (size_t pos = 0; pos < text.size();) {
    size_t end = text.find(',', pos);
    if (end == std::string::npos)
      end = text.size();
    const std::string item = text.substr(pos, end - pos);
    pos = end + 1;
    const size_t star = item.find('*');
    TestFrame frame{};
    if (star == std::string::npos || star == 0 || star % 2 != 0 || star / 2 > this->radio_->max_packet_size())
      return bad_request(request, "Bad frame");
    frame.len = star / 2;
    const int count = atoi(item.c_str() + star + 1);
    if (count < 1 || count > 1000 || !parse_hex(item.substr(0, star), frame.data, frame.len))
      return bad_request(request, "Bad frame");
    frame.count = count;
    parsed.push_back(frame);
  }

  std::vector<TestFrame> frames;
  const bool more = request->arg("more") == "1";
  {
    LockGuard guard(this->lock_);
    if (request->arg("first") == "1")
      this->test_frames_.clear();
    if (this->test_frames_.size() + parsed.size() <= MAX_TEST_FRAMES)
      this->test_frames_.insert(this->test_frames_.end(), parsed.begin(), parsed.end());
    if (!more)
      frames.swap(this->test_frames_);
  }
  if (more)
    return this->send_started_(request);

  uint32_t rate, interval;
  if (!get_number(request, "rate", 0, 2, &rate) || !get_number(request, "interval", 5, 1000, &interval))
    return bad_request(request, "Bad rate or interval");
  std::vector<uint8_t> channels;
  const std::string list = request->arg("channels");
  for (const char *p = list.c_str(); *p != '\0' && channels.size() < CHANNEL_COUNT;) {
    char *end;
    const unsigned long channel = strtoul(p, &end, 10);
    if (end == p || channel >= CHANNEL_COUNT)
      return bad_request(request, "Bad channels");
    channels.push_back(channel);
    p = *end == ',' ? end + 1 : end;
  }
  uint32_t total_ms = 0;
  for (const auto &frame : frames)
    total_ms += frame.count * interval;
  if (channels.empty() || frames.empty() || total_ms > MAX_JOB_MS)
    return bad_request(request, "Nothing to send, or too long");

  const uint32_t id = this->begin_job_();
  this->start_job_(std::make_unique<TestSendJob>(this, id, static_cast<DataRate>(rate), interval, std::move(channels),
                                                 std::move(frames)));
  this->send_started_(request);
}

}  // namespace esphome::rf_remote_learner
