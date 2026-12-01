/*
 * Test helpers of fake-freertos (not part of FreeRTOS; every name starts with fake_). Include after FreeRTOS.h:
 *
 *   #include "FreeRTOS.h"
 *   #include "task.h"
 *   #include "fake_freertos.h"
 */
#ifndef FAKE_FREERTOS_H
#define FAKE_FREERTOS_H

#ifndef INC_FREERTOS_H
    #error "include FreeRTOS.h must appear in source files before include fake_freertos.h"
#endif
#include "task.h"

/* Back to a clean kernel: tick 0, no tasks, no timers, heap statistics cleared. Call it in setUp. */
void fake_freertos_reset( void );

/* Time passes: the tick counter moves one tick at a time and software timers that become due fire (their callbacks run
 * in the caller's context). Blocking calls with a timeout and vTaskDelay do this internally. */
void fake_tick_advance( TickType_t xTicks );

/* Tasks never run by themselves. This calls the task's entry function once, with that task as the current one
 * (xTaskGetCurrentTaskHandle, NULL-handle notifications, mutex holder). */
void fake_task_run( TaskHandle_t xTask );

int fake_scheduler_started( void );               /* was vTaskStartScheduler() called? */
UBaseType_t fake_task_count_created( void );      /* tasks created since the last fake_freertos_reset() */

/* Heap (pvPortMalloc) failure injection. Every dynamically created kernel object draws from this heap. */
void fake_heap_set_limit( size_t xBytes );        /* shrink the available heap; 0 makes every allocation fail */
void fake_heap_fail_after( int lAllocations );    /* let n more allocations succeed, then fail one */
void fake_heap_reset( void );

#endif /* FAKE_FREERTOS_H */
