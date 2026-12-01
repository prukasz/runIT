#pragma once
/* ESP-IDF's ring buffer (esp_ringbuf) on the PC: a list of items with the byte accounting of a no-split ring (an 8 B
 * header and the size rounded up to 4 per item). A receive that would wait lets the other tasks run first
 * (host_freertos.c). */
#include <stddef.h>
#include "freertos/FreeRTOS.h"

typedef void* RingbufHandle_t;
typedef struct {
  int unused;
} StaticRingbuffer_t;
typedef enum { RINGBUF_TYPE_NOSPLIT, RINGBUF_TYPE_ALLOWSPLIT, RINGBUF_TYPE_BYTEBUF } RingbufferType_t;

RingbufHandle_t xRingbufferCreate(size_t size, RingbufferType_t type);
RingbufHandle_t xRingbufferCreateStatic(size_t size, RingbufferType_t type, uint8_t* storage, StaticRingbuffer_t* st);
void vRingbufferDelete(RingbufHandle_t rb);
void vRingbufferGetInfo(RingbufHandle_t rb, UBaseType_t* free_pos, UBaseType_t* read_pos, UBaseType_t* write_pos,
                        UBaseType_t* acq_pos, UBaseType_t* items_waiting);
BaseType_t xRingbufferSendAcquire(RingbufHandle_t rb, void** item, size_t size, TickType_t ticks);
BaseType_t xRingbufferSendComplete(RingbufHandle_t rb, void* item);
BaseType_t xRingbufferSend(RingbufHandle_t rb, const void* data, size_t size, TickType_t ticks);
BaseType_t xRingbufferSendFromISR(RingbufHandle_t rb, const void* data, size_t size, BaseType_t* woken);
void* xRingbufferReceive(RingbufHandle_t rb, size_t* size, TickType_t ticks);
void vRingbufferReturnItem(RingbufHandle_t rb, void* item);
