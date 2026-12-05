/* Stand-ins for ESP-IDF's heap with caps and esp_timer (include/esp_heap_caps.h, esp_timer.h). */
#include <stdlib.h>
#include <string.h>

#include "esp_heap_caps.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/timers.h"

/* ---- Heap ---- */

static size_t s_heap_limit;  // 0: no limit

void host_heap_limit(size_t bytes) {
  s_heap_limit = bytes;
}

void* heap_caps_malloc(size_t size, uint32_t caps) {
  (void)caps;
  if (s_heap_limit != 0 && size > s_heap_limit) return NULL;
  return malloc(size);
}

void* heap_caps_calloc(size_t n, size_t size, uint32_t caps) {
  (void)caps;
  if (s_heap_limit != 0 && n * size > s_heap_limit) return NULL;
  return calloc(n, size);
}

void heap_caps_free(void* ptr) {
  free(ptr);
}

size_t heap_caps_get_largest_free_block(uint32_t caps) {
  (void)caps;
  return s_heap_limit != 0 ? s_heap_limit : (size_t)1 << 20;
}

/* ---- esp_timer: a FreeRTOS software timer, so it fires as the tick moves (host_ms) ---- */

struct esp_timer {
  esp_timer_cb_t cb;
  void* arg;
  TimerHandle_t timer;
};

int64_t esp_timer_get_time(void) {
  return (int64_t)xTaskGetTickCount() * 1000;  // a tick is a millisecond here
}

static void timer_fired(TimerHandle_t t) {
  struct esp_timer* e = (struct esp_timer*)pvTimerGetTimerID(t);
  e->cb(e->arg);
}

esp_err_t esp_timer_create(const esp_timer_create_args_t* args, esp_timer_handle_t* out) {
  if (args == NULL || args->callback == NULL || out == NULL) return ESP_ERR_INVALID_ARG;
  struct esp_timer* e = calloc(1, sizeof(*e));
  if (e == NULL) return ESP_ERR_NO_MEM;
  e->cb = args->callback;
  e->arg = args->arg;
  e->timer = xTimerCreate(args->name ? args->name : "esp_timer", 1, pdTRUE, e, timer_fired);
  if (e->timer == NULL) {
    free(e);
    return ESP_ERR_NO_MEM;
  }
  *out = e;
  return ESP_OK;
}

esp_err_t esp_timer_start_periodic(esp_timer_handle_t timer, uint64_t period_us) {
  if (timer == NULL) return ESP_ERR_INVALID_ARG;
  TickType_t ticks = (TickType_t)(period_us / 1000u);
  if (ticks == 0) ticks = 1;
  (void)xTimerChangePeriod(timer->timer, ticks, 0);
  return xTimerStart(timer->timer, 0) == pdPASS ? ESP_OK : ESP_FAIL;
}

esp_err_t esp_timer_stop(esp_timer_handle_t timer) {
  if (timer == NULL) return ESP_ERR_INVALID_ARG;
  return xTimerStop(timer->timer, 0) == pdPASS ? ESP_OK : ESP_ERR_INVALID_STATE;
}
