#pragma once
/* Host stand-in for core/utils: only what errors uses (the real one pulls in all of FreeRTOS). */
#include <assert.h>
#include <limits.h>
#include <stdarg.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

#define ARRAY_LEN(a) (sizeof(a) / sizeof((a)[0]))
#define U_PSRAM_BSS  // internal RAM: the host has no PSRAM
#define MUST_USE     __attribute__((warn_unused_result))

#include "freertos/FreeRTOS.h"
#include "freertos/queue.h"
#include "freertos/ringbuf.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "host_freertos.h"

/* The static-object macros of core/utils (utils.h), with the same names and meaning. */
#define U_RINGBUFFER_DEFINE(name, buffer_size, type)                                             \
  static uint8_t _##name##_storage[(buffer_size)] __attribute__((aligned(4)));                   \
  static StaticRingbuffer_t _##name##_struct;                                                    \
  RingbufHandle_t name = NULL;                                                                   \
  __attribute__((constructor)) static void _init_##name(void) {                                  \
    name = xRingbufferCreateStatic((buffer_size), (type), _##name##_storage, &_##name##_struct); \
  }

#define U_BINARY_SEM_DEFINE(name)                               \
  static StaticSemaphore_t _##name##_buffer;                    \
  SemaphoreHandle_t name = NULL;                                \
  __attribute__((constructor)) static void _init_##name(void) { \
    name = xSemaphoreCreateBinaryStatic(&_##name##_buffer);     \
  }

#define U_MUTEX_DEFINE(name)                                    \
  static StaticSemaphore_t _##name##_buffer;                    \
  SemaphoreHandle_t name = NULL;                                \
  __attribute__((constructor)) static void _init_##name(void) { \
    name = xSemaphoreCreateMutexStatic(&_##name##_buffer);      \
  }

#define U_RECURSIVE_MUTEX_DEFINE(name)                              \
  static StaticSemaphore_t _##name##_buffer;                        \
  SemaphoreHandle_t name = NULL;                                    \
  __attribute__((constructor)) static void _init_##name(void) {     \
    name = xSemaphoreCreateRecursiveMutexStatic(&_##name##_buffer); \
  }

#define U_TASK_DEFINE(name, stack_words)             \
  static StackType_t _##name##_stack[(stack_words)]; \
  static StaticTask_t _##name##_tcb;                 \
  TaskHandle_t name = NULL

// A task the test runs (host_freertos.h): it never runs by itself.
#define U_TASK_START(name, task_func, param, priority)                                                 \
  do {                                                                                                 \
    name = host_task_create((task_func), #name, (param), (priority), _##name##_stack, &_##name##_tcb); \
  } while (0)

// The core is the board's to pick; one thread runs here.
#define U_TASK_START_ON_CORE(name, task_func, param, priority, core_id) \
  do {                                                                  \
    (void)(core_id);                                                    \
    U_TASK_START(name, task_func, param, priority);                     \
  } while (0)

#define U_QUEUE_DEFINE(name, length, item_size)                                             \
  static uint8_t _##name##_storage[(length) * (item_size)] __attribute__((aligned(4)));     \
  static StaticQueue_t _##name##_buffer;                                                    \
  QueueHandle_t name = NULL;                                                                \
  __attribute__((constructor)) static void _init_##name(void) {                             \
    name = xQueueCreateStatic((length), (item_size), _##name##_storage, &_##name##_buffer); \
  }

#define NO_WAIT  0  // a timeout of 0 ticks; forever is portMAX_DELAY
#define MSEC(ms) ((TickType_t)(ms))  // a tick is a millisecond here

static inline void u_ringbuf_clear(RingbufHandle_t rb) {
  size_t size = 0;
  void* item = NULL;
  while (rb != NULL && (item = xRingbufferReceive(rb, &size, 0)) != NULL) {
    vRingbufferReturnItem(rb, item);
  }
}

/* The critical section (portMUX_TYPE, portENTER_CRITICAL...) is freertos/FreeRTOS.h's, as on the board. */

static inline SemaphoreHandle_t u__mutex_take(SemaphoreHandle_t mtx) {
  (void)xSemaphoreTake(mtx, portMAX_DELAY);
  return mtx;
}

static inline void u__mutex_release(SemaphoreHandle_t* mtx) {
  if (*mtx != NULL) {
    (void)xSemaphoreGive(*mtx);
  }
}

static inline SemaphoreHandle_t u__rmutex_take(SemaphoreHandle_t mtx) {
  (void)xSemaphoreTakeRecursive(mtx, portMAX_DELAY);
  return mtx;
}

static inline void u__rmutex_release(SemaphoreHandle_t* mtx) {
  if (*mtx != NULL) {
    (void)xSemaphoreGiveRecursive(*mtx);
  }
}

#define U__CONCAT2(a, b) a##b
#define U__CONCAT(a, b)  U__CONCAT2(a, b)

#define U_MUTEX_GUARD(mtx)                                                                                         \
  SemaphoreHandle_t U__CONCAT(_u_mtx_guard_, __COUNTER__) __attribute__((cleanup(u__mutex_release), unused)) = \
      u__mutex_take(mtx)

#define U_RMUTEX_GUARD(mtx)                                                                                         \
  SemaphoreHandle_t U__CONCAT(_u_rmtx_guard_, __COUNTER__) __attribute__((cleanup(u__rmutex_release), unused)) = \
      u__rmutex_take(mtx)
