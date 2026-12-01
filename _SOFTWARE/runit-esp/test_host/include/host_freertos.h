#pragma once
/* The test's side of FreeRTOS on the PC (src/host_freertos.c). Nothing runs by itself and no time passes by itself:
 *
 *   host_idle()          runs the components' tasks until none of them has anything to do (each runs until it waits)
 *   host_ms(ms)          time passes a millisecond at a time; after each one the tasks run (board timers come due)
 *   host_task_run(task)  one task, until it waits
 *
 * A task is a component's U_TASK_START (utils.h), with a thread of its own (its __thread variables are its own), but
 * only one thread runs at a time: a task's turn ends when it waits for something nothing can give it yet, and its next
 * turn goes on from that wait (its timeout counts the ticks that passed meanwhile). A wait in the test itself (a
 * semaphore, a notification, a ring buffer) runs the tasks first, then lets time pass up to its timeout; portMAX_DELAY
 * with nothing to run fails at once. So a test never sleeps: it publishes, sends or starts, then calls host_idle() or
 * host_ms() and checks the state. */
#include <stdbool.h>
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"

void host_idle(void);
void host_ms(uint32_t ms);
void host_ticks_pass(uint32_t ticks);  // time passes and nothing else runs (a callback that takes long)
void host_task_run(TaskHandle_t task);

/* Every task the components made (U_TASK_START) forgotten: a test that starts a component again from nothing. */
void host_tasks_forget(void);

/* The caller acts as an ISR until it says otherwise (xPortInIsrContext). */
void host_isr_set(bool in_isr);

/* How U_TASK_START makes a task (utils.h): a static task the host can run. */
TaskHandle_t host_task_create(TaskFunction_t fn, const char* name, void* arg, UBaseType_t prio, StackType_t* stack,
                              StaticTask_t* tcb);
