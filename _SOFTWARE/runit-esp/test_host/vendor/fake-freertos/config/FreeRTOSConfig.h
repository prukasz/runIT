/*
 * Default configuration for fake-freertos, used when the project under test has no FreeRTOSConfig.h of its own. A project
 * that has one puts its directory before this one on the include path (-I app/config -I tests/fake-freertos/freertos); the default lives apart from the kernel headers in config/ so that this works and
 * that file wins. The real headers hide APIs behind these switches, so the fake exposes exactly what your config enables.
 */
#ifndef FREERTOS_CONFIG_H
#define FREERTOS_CONFIG_H

#define configUSE_PREEMPTION                      1
#define configUSE_TICKLESS_IDLE                   0
#define configUSE_IDLE_HOOK                       0
#define configUSE_TICK_HOOK                       0
#define configUSE_MALLOC_FAILED_HOOK              0
#define configCHECK_FOR_STACK_OVERFLOW            0
#define configTICK_RATE_HZ                        ( ( TickType_t ) 1000 )
#define configMAX_PRIORITIES                      7
#define configMINIMAL_STACK_SIZE                  ( ( unsigned short ) 128 )
#define configMAX_TASK_NAME_LEN                   16
#define configTICK_TYPE_WIDTH_IN_BITS             TICK_TYPE_WIDTH_32_BITS
#define configIDLE_SHOULD_YIELD                   1
#define configTOTAL_HEAP_SIZE                     ( ( size_t ) ( 64 * 1024 ) )

#define configSUPPORT_DYNAMIC_ALLOCATION          1
#define configSUPPORT_STATIC_ALLOCATION           1

#define configUSE_MUTEXES                         1
#define configUSE_RECURSIVE_MUTEXES               1
#define configUSE_COUNTING_SEMAPHORES             1
#define configUSE_TASK_NOTIFICATIONS              1
#define configTASK_NOTIFICATION_ARRAY_ENTRIES     3
#define configUSE_QUEUE_SETS                      1
#define configUSE_TIMERS                          1
#define configTIMER_TASK_PRIORITY                 ( configMAX_PRIORITIES - 1 )
#define configTIMER_QUEUE_LENGTH                  10
#define configTIMER_TASK_STACK_DEPTH              configMINIMAL_STACK_SIZE
#define configUSE_EVENT_GROUPS                    1
#define configUSE_STREAM_BUFFERS                  1
#define configQUEUE_REGISTRY_SIZE                 8
#define configNUM_THREAD_LOCAL_STORAGE_POINTERS   2
#define configUSE_APPLICATION_TASK_TAG            1
#define configUSE_TRACE_FACILITY                  1

#define INCLUDE_vTaskPrioritySet                  1
#define INCLUDE_uxTaskPriorityGet                 1
#define INCLUDE_vTaskDelete                       1
#define INCLUDE_vTaskSuspend                      1
#define INCLUDE_xTaskResumeFromISR                1
#define INCLUDE_vTaskDelayUntil                   1
#define INCLUDE_vTaskDelay                        1
#define INCLUDE_xTaskGetSchedulerState            1
#define INCLUDE_xTaskGetCurrentTaskHandle         1
#define INCLUDE_uxTaskGetStackHighWaterMark       1
#define INCLUDE_xTaskGetHandle                    1
#define INCLUDE_xTaskAbortDelay                   1
#define INCLUDE_eTaskGetState                     1
#define INCLUDE_xTimerPendFunctionCall            1
#define INCLUDE_xSemaphoreGetMutexHolder          1
#define INCLUDE_xTaskGetIdleTaskHandle            1

#define configASSERT( x )    do { if( !( x ) ) { fake_freertos_assert_failed( #x, __FILE__, __LINE__ ); } } while( 0 )
void fake_freertos_assert_failed( const char * expr, const char * file, int line );

#endif /* FREERTOS_CONFIG_H */
