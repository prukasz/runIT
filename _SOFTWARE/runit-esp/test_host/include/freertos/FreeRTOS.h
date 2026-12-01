#pragma once
/* ESP-IDF's FreeRTOS on the PC: the real kernel headers (vendor/fake-freertos/freertos, a model behind them) with the
 * additions of ESP-IDF's port that the firmware uses. Nothing runs by itself: test_host/src/host_freertos.c runs the
 * tasks when a test lets them (host_freertos.h, HOST_TESTS.MD). */
#include <FreeRTOS.h>

/* A critical section with its spinlock, as on the ESP32: one thread, nothing to exclude. */
typedef int portMUX_TYPE;
#define portMUX_INITIALIZER_UNLOCKED 0
#undef portENTER_CRITICAL
#undef portEXIT_CRITICAL
#define portENTER_CRITICAL(m)      ((void)(m))
#define portEXIT_CRITICAL(m)       ((void)(m))
#define portENTER_CRITICAL_SAFE(m) ((void)(m))
#define portEXIT_CRITICAL_SAFE(m)  ((void)(m))
#define portENTER_CRITICAL_ISR(m)  ((void)(m))
#define portEXIT_CRITICAL_ISR(m)   ((void)(m))

/* An ISR: the caller is one while a test says so (host_isr_set), so the ISR side of a component runs on the PC. */
BaseType_t xPortInIsrContext(void);
