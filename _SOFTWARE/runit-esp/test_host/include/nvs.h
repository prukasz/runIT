#pragma once
/* Host stand-in for ESP-IDF's nvs.h: the blobs of the default partition, kept in memory (src/host_platform.c). */
#include <stddef.h>
#include <stdint.h>
#include "esp_err.h"

typedef uint32_t nvs_handle_t;
typedef enum { NVS_READONLY, NVS_READWRITE } nvs_open_mode_t;

#define ESP_ERR_NVS_NOT_FOUND     0x1102  /* the values ESP-IDF uses */
#define ESP_ERR_NVS_INVALID_LENGTH 0x110c

esp_err_t nvs_open(const char* ns, nvs_open_mode_t mode, nvs_handle_t* out);
esp_err_t nvs_set_blob(nvs_handle_t h, const char* key, const void* value, size_t len);
/* `out` NULL: only the stored length in *len. */
esp_err_t nvs_get_blob(nvs_handle_t h, const char* key, void* out, size_t* len);
esp_err_t nvs_erase_key(nvs_handle_t h, const char* key);
esp_err_t nvs_commit(nvs_handle_t h);

/* The test's side: every blob forgotten (an erased partition). */
void host_nvs_clear(void);
