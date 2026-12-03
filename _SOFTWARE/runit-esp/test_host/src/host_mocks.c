#include <stdarg.h>
#include <stdbool.h>
#include <stdio.h>
#include <time.h>
#include "host_mocks.h"
#include "board_time.h"
#include "esp_err.h"
#include "esp_random.h"

static uint64_t s_now_ms;
void host_time_set(uint64_t ms) { s_now_ms = ms; }
uint64_t board_time_now_ms(void) { return s_now_ms; }
uint64_t board_time_uptime_us(void) { return s_now_ms * 1000u; }
uint64_t board_time_uptime_ms(void) { return board_time_now_ms(); }
uint64_t board_time_at_uptime_ms(uint64_t uptime_ms) { return uptime_ms; }

static uint64_t s_unix_ms;
uint64_t board_time_unix_ms(void) { return s_unix_ms; }
bool board_time_set(uint64_t unix_ms) {
  if (unix_ms == 0) {
    return false;
  }
  s_unix_ms = unix_ms;
  return true;
}

static uint32_t s_restarts;
void esp_restart(void) { s_restarts++; }
uint32_t host_restart_count(void) { return s_restarts; }
void host_restart_reset(void) { s_restarts = 0; }

static uint32_t s_random;
uint32_t esp_random(void) { return s_random; }
void host_random_set(uint32_t value) { s_random = value; }

static vprintf_like_t s_vprintf;
static esp_log_level_t s_global_level = ESP_LOG_INFO;
vprintf_like_t esp_log_set_vprintf(vprintf_like_t fn) {
  vprintf_like_t prev = s_vprintf;
  s_vprintf = fn;
  return prev;
}
void esp_log_level_set(const char* tag, esp_log_level_t level) {
  (void)tag;
  s_global_level = level;
}
esp_log_level_t host_log_level_get(void) { return s_global_level; }

const char* esp_err_to_name(esp_err_t code) {
  switch (code) {
    case ESP_OK: return "ESP_OK";
    case ESP_FAIL: return "ESP_FAIL";
    case ESP_ERR_NO_MEM: return "ESP_ERR_NO_MEM";
    case ESP_ERR_INVALID_ARG: return "ESP_ERR_INVALID_ARG";
    case ESP_ERR_INVALID_STATE: return "ESP_ERR_INVALID_STATE";
    default: return "ESP_ERR_?";
  }
}

#define LOG_MAX 64
#define LOG_LEN 320
static char s_lines[LOG_MAX][LOG_LEN];
static esp_log_level_t s_levels[LOG_MAX];
static int s_count;
static bool s_echo;
void host_log_echo(bool on) { s_echo = on; }

void host_log(esp_log_level_t level, const char* tag, const char* fmt, ...) {
  if (s_count < LOG_MAX) {
    va_list a;
    va_start(a, fmt);
    vsnprintf(s_lines[s_count], LOG_LEN, fmt, a);
    va_end(a);
    s_levels[s_count++] = level;
  }
  if (s_echo) {
    static const char k_letter[] = "NEWIDV";
    va_list a;
    va_start(a, fmt);
    fprintf(stderr, "%c %s: ", k_letter[level <= ESP_LOG_VERBOSE ? level : 0], tag);
    vfprintf(stderr, fmt, a);
    fputc(10, stderr);
    va_end(a);
  }
}
void host_log_clear(void) { s_count = 0; }
int host_log_count(void) { return s_count; }
const char* host_log_line(int i) { return s_lines[i]; }
esp_log_level_t host_log_level(int i) { return s_levels[i]; }
