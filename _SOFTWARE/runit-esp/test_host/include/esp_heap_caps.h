#pragma once
/* Host stand-in for ESP-IDF's esp_heap_caps.h: the C heap, whatever the caps. */
#include <stddef.h>
#include <stdint.h>

#define MALLOC_CAP_8BIT     (1u << 2)
#define MALLOC_CAP_INTERNAL (1u << 11)
#define MALLOC_CAP_SPIRAM   (1u << 10)

void* heap_caps_malloc(size_t size, uint32_t caps);
void* heap_caps_calloc(size_t n, size_t size, uint32_t caps);
void heap_caps_free(void* ptr);
size_t heap_caps_get_largest_free_block(uint32_t caps);

/* The test's side: an allocation of more than `bytes` fails (0: no limit), as a full heap on the board. */
void host_heap_limit(size_t bytes);
