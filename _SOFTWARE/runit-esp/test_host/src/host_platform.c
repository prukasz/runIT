/* Stand-ins for ESP-IDF's heap with caps, esp_timer and the NVS blobs (include/esp_heap_caps.h, esp_timer.h, nvs.h). */
#include <stdlib.h>
#include <string.h>

#include "esp_heap_caps.h"
#include "esp_timer.h"
#include "freertos/FreeRTOS.h"
#include "freertos/timers.h"
#include "nvs.h"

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

/* ---- NVS: the blobs of the default partition, in memory ---- */

#define HOST_NVS_MAX   8
#define HOST_NVS_KEY   16
#define HOST_NVS_BYTES 8192

typedef struct {
  bool used;
  nvs_handle_t ns;
  char key[HOST_NVS_KEY];
  size_t len;
  uint8_t data[HOST_NVS_BYTES];
} host_blob_t;

static host_blob_t s_blobs[HOST_NVS_MAX];
static char s_ns[HOST_NVS_MAX][HOST_NVS_KEY];

void host_nvs_clear(void) {
  memset(s_blobs, 0, sizeof(s_blobs));
}

esp_err_t nvs_open(const char* ns, nvs_open_mode_t mode, nvs_handle_t* out) {
  (void)mode;
  if (ns == NULL || out == NULL) return ESP_ERR_INVALID_ARG;
  for (uint32_t i = 0; i < HOST_NVS_MAX; i++) {
    if (s_ns[i][0] == '\0') strncpy(s_ns[i], ns, HOST_NVS_KEY - 1);
    if (strncmp(s_ns[i], ns, HOST_NVS_KEY - 1) == 0) {
      *out = i + 1;
      return ESP_OK;
    }
  }
  return ESP_ERR_NO_MEM;
}

static host_blob_t* blob_find(nvs_handle_t h, const char* key) {
  for (uint32_t i = 0; i < HOST_NVS_MAX; i++) {
    if (s_blobs[i].used && s_blobs[i].ns == h && strncmp(s_blobs[i].key, key, HOST_NVS_KEY - 1) == 0) return &s_blobs[i];
  }
  return NULL;
}

esp_err_t nvs_set_blob(nvs_handle_t h, const char* key, const void* value, size_t len) {
  if (key == NULL || (value == NULL && len > 0)) return ESP_ERR_INVALID_ARG;
  if (len > HOST_NVS_BYTES) return ESP_ERR_NVS_INVALID_LENGTH;
  host_blob_t* b = blob_find(h, key);
  for (uint32_t i = 0; b == NULL && i < HOST_NVS_MAX; i++) {
    if (!s_blobs[i].used) b = &s_blobs[i];
  }
  if (b == NULL) return ESP_ERR_NO_MEM;
  b->used = true;
  b->ns = h;
  strncpy(b->key, key, HOST_NVS_KEY - 1);
  b->len = len;
  if (len > 0) memcpy(b->data, value, len);
  return ESP_OK;
}

esp_err_t nvs_get_blob(nvs_handle_t h, const char* key, void* out, size_t* len) {
  if (key == NULL || len == NULL) return ESP_ERR_INVALID_ARG;
  const host_blob_t* b = blob_find(h, key);
  if (b == NULL) return ESP_ERR_NVS_NOT_FOUND;
  if (out == NULL) {
    *len = b->len;
    return ESP_OK;
  }
  if (*len < b->len) return ESP_ERR_NVS_INVALID_LENGTH;
  memcpy(out, b->data, b->len);
  *len = b->len;
  return ESP_OK;
}

esp_err_t nvs_erase_key(nvs_handle_t h, const char* key) {
  host_blob_t* b = blob_find(h, key);
  if (b == NULL) return ESP_ERR_NVS_NOT_FOUND;
  b->used = false;
  return ESP_OK;
}

esp_err_t nvs_commit(nvs_handle_t h) {
  (void)h;
  return ESP_OK;
}
