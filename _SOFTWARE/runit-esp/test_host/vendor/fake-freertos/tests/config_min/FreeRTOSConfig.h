/* Smallest configuration the kernel accepts: dynamic allocation only, every optional feature off. The stubs must still
 * compile against it (tools/check.sh), because they are built with the configuration of the project under test. */
#ifndef FREERTOS_CONFIG_H
#define FREERTOS_CONFIG_H

#define configUSE_PREEMPTION                1
#define configTICK_RATE_HZ                  ( ( TickType_t ) 100 )
#define configTICK_TYPE_WIDTH_IN_BITS       TICK_TYPE_WIDTH_32_BITS
#define configMAX_PRIORITIES                4
#define configMINIMAL_STACK_SIZE            ( ( unsigned short ) 64 )
#define configTOTAL_HEAP_SIZE               ( ( size_t ) ( 8 * 1024 ) )
#define configUSE_IDLE_HOOK                 0
#define configUSE_TICK_HOOK                 0
#define configSUPPORT_DYNAMIC_ALLOCATION    1
#define configSUPPORT_STATIC_ALLOCATION     0
#define configUSE_TIMERS                    0
#define configUSE_EVENT_GROUPS              0
#define configUSE_STREAM_BUFFERS            0
#define configUSE_TASK_NOTIFICATIONS        0
#define configUSE_MUTEXES                   0
#define configUSE_COUNTING_SEMAPHORES       0
#define configUSE_RECURSIVE_MUTEXES         0
#define configUSE_QUEUE_SETS                0
#define configQUEUE_REGISTRY_SIZE           0
#define configUSE_TRACE_FACILITY            0
#define configUSE_APPLICATION_TASK_TAG      0
#define configNUM_THREAD_LOCAL_STORAGE_POINTERS 0
#define configASSERT( x )    ( ( void ) ( x ) )

#endif
