#pragma once
/* ESP-IDF's task.h on the PC (freertos/FreeRTOS.h): the kernel's, with ESP-IDF's critical section that takes its lock,
 * and a notification wait that lets the other tasks run first (host_freertos.c). */
#include "freertos/FreeRTOS.h"
#include <task.h>

#undef taskENTER_CRITICAL
#undef taskEXIT_CRITICAL
#define taskENTER_CRITICAL(m) portENTER_CRITICAL(m)
#define taskEXIT_CRITICAL(m)  portEXIT_CRITICAL(m)

uint32_t host_notify_take(BaseType_t clear_on_exit, TickType_t ticks);
#undef ulTaskNotifyTake
#define ulTaskNotifyTake(clear_on_exit, ticks) host_notify_take((clear_on_exit), (ticks))

/* A delay is a wait for the tick (host_freertos.c): a task gives its turn back until the tick reaches it; the test
 * runs the tasks and lets time pass, as at any wait of its own. */
void host_task_delay(TickType_t ticks);
#define vTaskDelay(ticks) host_task_delay(ticks)
