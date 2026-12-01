#include <string.h>
#include "FreeRTOS.h"
#include "task.h"
#include "fake_freertos.h"

#define MAX_TASKS    64

struct tskTaskControlBlock
{
    char name[ configMAX_TASK_NAME_LEN ];
    TaskFunction_t fn;
    void * arg;
    UBaseType_t prio;
    UBaseType_t base_prio;
    UBaseType_t number;
    UBaseType_t id;
    eTaskState state;
    uint32_t notify_val[ configTASK_NOTIFICATION_ARRAY_ENTRIES ];
    uint8_t notify_pending[ configTASK_NOTIFICATION_ARRAY_ENTRIES ];
    StackType_t * stack;
    void * tag;
    void * tls[ 2 ];
    int dynamic;
    int pending_free;
};
_Static_assert( sizeof( struct tskTaskControlBlock ) <= sizeof( StaticTask_t ),
                "StaticTask_t is too small for the task model; shrink struct tskTaskControlBlock" );

/* Defined in timers.c; weak so a test that does not link it still links. */
extern void fake_timers_tick( TickType_t now ) __attribute__( ( weak ) );
extern void fake_timers_reset( void ) __attribute__( ( weak ) );

static struct tskTaskControlBlock main_task = { .name = "main", .state = eRunning };
static struct tskTaskControlBlock idle_task = { .name = "IDLE", .state = eReady };
static struct tskTaskControlBlock * current = &main_task;
static struct tskTaskControlBlock * live[ MAX_TASKS ];
static TickType_t tick;
static int started;
static UBaseType_t created;
static UBaseType_t suspended_depth;

static void block( TickType_t ticks )
{
    if( ( ticks != 0 ) && ( ticks != portMAX_DELAY ) )
    {
        fake_tick_advance( ticks );
    }
}

static struct tskTaskControlBlock * self( TaskHandle_t h )
{
    return ( h != NULL ) ? h : current;
}

static struct tskTaskControlBlock * init_tcb( struct tskTaskControlBlock * t, TaskFunction_t fn, const char * name,
                                              void * arg, UBaseType_t prio, StackType_t * stack )
{
    memset( t, 0, sizeof( *t ) );
    if( name != NULL )
    {
        strncpy( t->name, name, configMAX_TASK_NAME_LEN - 1 );
    }
    t->fn = fn;
    t->arg = arg;
    t->prio = t->base_prio = prio;
    t->state = eReady;
    t->stack = stack;
    t->id = ++created;
    for( int i = 0; i < MAX_TASKS; i++ )
    {
        if( live[ i ] == NULL )
        {
            live[ i ] = t;
            break;
        }
    }
    return t;
}

static void untrack( struct tskTaskControlBlock * t )
{
    for( int i = 0; i < MAX_TASKS; i++ )
    {
        if( live[ i ] == t )
        {
            live[ i ] = NULL;
        }
    }
}

void fake_tick_advance( TickType_t xTicks )
{
    for( TickType_t i = 0; i < xTicks; i++ )
    {
        tick++;
        if( fake_timers_tick != NULL )
        {
            fake_timers_tick( tick );
        }
    }
}

void fake_freertos_reset( void )
{
    for( int i = 0; i < MAX_TASKS; i++ )
    {
        if( ( live[ i ] != NULL ) && live[ i ]->dynamic )
        {
            vPortFree( live[ i ] );
        }
        live[ i ] = NULL;
    }
    main_task = ( struct tskTaskControlBlock ) { .name = "main", .state = eRunning };
    idle_task = ( struct tskTaskControlBlock ) { .name = "IDLE", .state = eReady };
    current = &main_task;
    tick = 0;
    started = 0;
    created = 0;
    suspended_depth = 0;
    if( fake_timers_reset != NULL )
    {
        fake_timers_reset();
    }
    fake_heap_reset();
}

void fake_task_run( TaskHandle_t xTask )
{
    if( ( xTask == NULL ) || ( xTask->fn == NULL ) || ( xTask->state == eDeleted ) )
    {
        return;
    }

    struct tskTaskControlBlock * prev = current;
    current = xTask;
    xTask->state = eRunning;
    xTask->fn( xTask->arg );
    current = prev;

    if( xTask->pending_free )
    {
        vPortFree( xTask );
    }
    else if( xTask->state == eRunning )
    {
        xTask->state = eReady;
    }
}

int fake_scheduler_started( void )
{
    return started;
}

UBaseType_t fake_task_count_created( void )
{
    return created;
}

/* ---- creation and deletion ---- */

#if ( configSUPPORT_DYNAMIC_ALLOCATION == 1 )
    FAKE_WEAK BaseType_t xTaskCreate( TaskFunction_t pxTaskCode, const char * const pcName, const configSTACK_DEPTH_TYPE uxStackDepth,
                                      void * const pvParameters, UBaseType_t uxPriority, TaskHandle_t * const pxCreatedTask )
    {
        ( void ) uxStackDepth;
        struct tskTaskControlBlock * t = pvPortMalloc( sizeof( *t ) );

        if( t == NULL )
        {
            return errCOULD_NOT_ALLOCATE_REQUIRED_MEMORY;
        }
        init_tcb( t, pxTaskCode, pcName, pvParameters, uxPriority, NULL )->dynamic = 1;
        if( pxCreatedTask != NULL )
        {
            *pxCreatedTask = t;
        }
        return pdPASS;
    }
#endif /* if ( configSUPPORT_DYNAMIC_ALLOCATION == 1 ) */

#if ( configSUPPORT_STATIC_ALLOCATION == 1 )
    FAKE_WEAK TaskHandle_t xTaskCreateStatic( TaskFunction_t pxTaskCode, const char * const pcName, const configSTACK_DEPTH_TYPE uxStackDepth,
                                              void * const pvParameters, UBaseType_t uxPriority, StackType_t * const puxStackBuffer,
                                              StaticTask_t * const pxTaskBuffer )
    {
        ( void ) uxStackDepth;
        if( ( pxTaskBuffer == NULL ) || ( puxStackBuffer == NULL ) )
        {
            return NULL;
        }
        return init_tcb( ( struct tskTaskControlBlock * ) pxTaskBuffer, pxTaskCode, pcName, pvParameters, uxPriority, puxStackBuffer );
    }

    FAKE_WEAK BaseType_t xTaskGetStaticBuffers( TaskHandle_t xTask, StackType_t ** ppuxStackBuffer, StaticTask_t ** ppxTaskBuffer )
    {
        struct tskTaskControlBlock * t = self( xTask );

        if( t->dynamic )
        {
            return pdFALSE;
        }
        if( ppuxStackBuffer != NULL )
        {
            *ppuxStackBuffer = t->stack;
        }
        *ppxTaskBuffer = ( StaticTask_t * ) t;
        return pdTRUE;
    }
#endif /* if ( configSUPPORT_STATIC_ALLOCATION == 1 ) */

FAKE_WEAK void vTaskDelete( TaskHandle_t xTaskToDelete )
{
    struct tskTaskControlBlock * t = self( xTaskToDelete );

    if( ( t == &main_task ) || ( t->state == eDeleted ) )
    {
        return;
    }
    untrack( t );
    t->state = eDeleted;
    if( t->dynamic )
    {
        if( t == current )
        {
            t->pending_free = 1; /* freed when fake_task_run returns */
        }
        else
        {
            vPortFree( t );
        }
    }
}

/* ---- delays and time ---- */

FAKE_WEAK void vTaskDelay( const TickType_t xTicksToDelay )
{
    block( xTicksToDelay );
}

FAKE_WEAK BaseType_t xTaskDelayUntil( TickType_t * const pxPreviousWakeTime, const TickType_t xTimeIncrement )
{
    TickType_t wake = *pxPreviousWakeTime + xTimeIncrement;
    BaseType_t delayed = ( wake != tick ) && ( ( TickType_t ) ( wake - tick ) < ( ( TickType_t ) 1 << 31 ) );

    if( delayed )
    {
        fake_tick_advance( wake - tick );
    }
    *pxPreviousWakeTime = wake;
    return delayed;
}

FAKE_WEAK TickType_t xTaskPeriodicDelay( TickType_t * const pxPreviousWakeTime, const TickType_t xTimeIncrement )
{
    TickType_t elapsed = tick - *pxPreviousWakeTime;
    TickType_t increments = elapsed / xTimeIncrement;

    *pxPreviousWakeTime += increments * xTimeIncrement;
    block( xTimeIncrement - ( elapsed - increments * xTimeIncrement ) );
    return increments;
}

FAKE_WEAK BaseType_t xTaskAbortDelay( TaskHandle_t xTask )
{
    ( void ) xTask;
    return pdFAIL; /* nothing ever sits in the Blocked state: waits return as timeouts */
}

FAKE_WEAK TickType_t xTaskGetTickCount( void )
{
    return tick;
}

FAKE_WEAK TickType_t xTaskGetTickCountFromISR( void )
{
    return tick;
}

FAKE_WEAK BaseType_t xTaskCatchUpTicks( TickType_t xTicksToCatchUp )
{
    fake_tick_advance( xTicksToCatchUp );
    return pdFALSE;
}

FAKE_WEAK void vTaskSetTimeOutState( TimeOut_t * const pxTimeOut )
{
    pxTimeOut->xOverflowCount = 0;
    pxTimeOut->xTimeOnEntering = tick;
}

FAKE_WEAK BaseType_t xTaskCheckForTimeOut( TimeOut_t * const pxTimeOut, TickType_t * const pxTicksToWait )
{
    TickType_t elapsed = tick - pxTimeOut->xTimeOnEntering;

    if( *pxTicksToWait == portMAX_DELAY )
    {
        return pdFALSE;
    }
    if( elapsed < *pxTicksToWait )
    {
        *pxTicksToWait -= elapsed;
        vTaskSetTimeOutState( pxTimeOut );
        return pdFALSE;
    }
    *pxTicksToWait = 0;
    return pdTRUE;
}

/* ---- task attributes and control ---- */

FAKE_WEAK UBaseType_t uxTaskPriorityGet( const TaskHandle_t xTask )
{
    return self( ( TaskHandle_t ) xTask )->prio;
}

FAKE_WEAK UBaseType_t uxTaskPriorityGetFromISR( const TaskHandle_t xTask )
{
    return uxTaskPriorityGet( xTask );
}

FAKE_WEAK UBaseType_t uxTaskBasePriorityGet( const TaskHandle_t xTask )
{
    return self( ( TaskHandle_t ) xTask )->base_prio;
}

FAKE_WEAK UBaseType_t uxTaskBasePriorityGetFromISR( const TaskHandle_t xTask )
{
    return uxTaskBasePriorityGet( xTask );
}

FAKE_WEAK void vTaskPrioritySet( TaskHandle_t xTask, UBaseType_t uxNewPriority )
{
    struct tskTaskControlBlock * t = self( xTask );

    t->prio = t->base_prio = ( uxNewPriority >= configMAX_PRIORITIES ) ? configMAX_PRIORITIES - 1 : uxNewPriority;
}

FAKE_WEAK void vTaskSuspend( TaskHandle_t xTaskToSuspend )
{
    self( xTaskToSuspend )->state = eSuspended;
}

FAKE_WEAK void vTaskResume( TaskHandle_t xTaskToResume )
{
    if( ( xTaskToResume != NULL ) && ( xTaskToResume->state == eSuspended ) )
    {
        xTaskToResume->state = eReady;
    }
}

FAKE_WEAK BaseType_t xTaskResumeFromISR( TaskHandle_t xTaskToResume )
{
    vTaskResume( xTaskToResume );
    return pdFALSE;
}

FAKE_WEAK eTaskState eTaskGetState( TaskHandle_t xTask )
{
    return ( xTask == NULL ) ? eInvalid : xTask->state;
}

FAKE_WEAK void vTaskStartScheduler( void )
{
    started = 1;
}

FAKE_WEAK void vTaskEndScheduler( void )
{
    started = 0;
}

FAKE_WEAK void vTaskSuspendAll( void )
{
    suspended_depth++;
}

FAKE_WEAK BaseType_t xTaskResumeAll( void )
{
    if( suspended_depth > 0 )
    {
        suspended_depth--;
    }
    return pdFALSE;
}

FAKE_WEAK BaseType_t xTaskGetSchedulerState( void )
{
    if( !started )
    {
        return taskSCHEDULER_NOT_STARTED;
    }
    return ( suspended_depth > 0 ) ? taskSCHEDULER_SUSPENDED : taskSCHEDULER_RUNNING;
}

FAKE_WEAK UBaseType_t uxTaskGetNumberOfTasks( void )
{
    UBaseType_t n = 0;

    for( int i = 0; i < MAX_TASKS; i++ )
    {
        n += ( live[ i ] != NULL );
    }
    return n;
}

FAKE_WEAK TaskHandle_t xTaskGetCurrentTaskHandle( void )
{
    return current;
}

FAKE_WEAK TaskHandle_t xTaskGetIdleTaskHandle( void )
{
    return &idle_task;
}

FAKE_WEAK TaskHandle_t xTaskGetIdleTaskHandleForCore( BaseType_t xCoreID )
{
    return ( xCoreID == 0 ) ? &idle_task : NULL;
}

FAKE_WEAK TaskHandle_t xTaskGetCurrentTaskHandleForCore( BaseType_t xCoreID )
{
    return ( xCoreID == 0 ) ? current : NULL;
}

FAKE_WEAK TaskHandle_t xTaskGetHandle( const char * pcNameToQuery )
{
    for( int i = 0; i < MAX_TASKS; i++ )
    {
        if( ( live[ i ] != NULL ) && ( strncmp( live[ i ]->name, pcNameToQuery, configMAX_TASK_NAME_LEN ) == 0 ) )
        {
            return live[ i ];
        }
    }
    return NULL;
}

FAKE_WEAK char * pcTaskGetName( TaskHandle_t xTaskToQuery )
{
    return self( xTaskToQuery )->name;
}

FAKE_WEAK UBaseType_t uxTaskGetStackHighWaterMark( TaskHandle_t xTask )
{
    ( void ) xTask;
    return configMINIMAL_STACK_SIZE;
}

FAKE_WEAK UBaseType_t uxTaskGetTaskNumber( TaskHandle_t xTask )
{
    return ( xTask != NULL ) ? xTask->number : 0;
}

FAKE_WEAK void vTaskSetTaskNumber( TaskHandle_t xTask, const UBaseType_t uxHandle )
{
    if( xTask != NULL )
    {
        xTask->number = uxHandle;
    }
}

#if ( configUSE_APPLICATION_TASK_TAG == 1 )
    FAKE_WEAK void vTaskSetApplicationTaskTag( TaskHandle_t xTask, TaskHookFunction_t pxHookFunction )
    {
        self( xTask )->tag = ( void * ) pxHookFunction;
    }

    FAKE_WEAK TaskHookFunction_t xTaskGetApplicationTaskTag( TaskHandle_t xTask )
    {
        return ( TaskHookFunction_t ) self( xTask )->tag;
    }

    FAKE_WEAK TaskHookFunction_t xTaskGetApplicationTaskTagFromISR( TaskHandle_t xTask )
    {
        return xTaskGetApplicationTaskTag( xTask );
    }

    FAKE_WEAK BaseType_t xTaskCallApplicationTaskHook( TaskHandle_t xTask, void * pvParameter )
    {
        TaskHookFunction_t hook = xTaskGetApplicationTaskTag( xTask );

        return ( hook != NULL ) ? hook( pvParameter ) : pdFAIL;
    }
#endif /* if ( configUSE_APPLICATION_TASK_TAG == 1 ) */

#if ( configNUM_THREAD_LOCAL_STORAGE_POINTERS > 0 )
    _Static_assert( configNUM_THREAD_LOCAL_STORAGE_POINTERS <= 2, "tls[] in the task model holds two pointers; enlarge it" );

    FAKE_WEAK void vTaskSetThreadLocalStoragePointer( TaskHandle_t xTaskToSet, BaseType_t xIndex, void * pvValue )
    {
        if( ( xIndex >= 0 ) && ( xIndex < configNUM_THREAD_LOCAL_STORAGE_POINTERS ) )
        {
            self( xTaskToSet )->tls[ xIndex ] = pvValue;
        }
    }

    FAKE_WEAK void * pvTaskGetThreadLocalStoragePointer( TaskHandle_t xTaskToQuery, BaseType_t xIndex )
    {
        return ( ( xIndex >= 0 ) && ( xIndex < configNUM_THREAD_LOCAL_STORAGE_POINTERS ) ) ? self( xTaskToQuery )->tls[ xIndex ] : NULL;
    }
#endif /* if ( configNUM_THREAD_LOCAL_STORAGE_POINTERS > 0 ) */

#if ( configUSE_TRACE_FACILITY == 1 )
    static void fill_status( const struct tskTaskControlBlock * t, TaskStatus_t * s )
    {
        memset( s, 0, sizeof( *s ) );
        s->xHandle = ( TaskHandle_t ) t;
        s->pcTaskName = t->name;
        s->xTaskNumber = t->id;
        s->eCurrentState = t->state;
        s->uxCurrentPriority = t->prio;
        s->uxBasePriority = t->base_prio;
        s->pxStackBase = t->stack;
        s->usStackHighWaterMark = configMINIMAL_STACK_SIZE;
    }

    FAKE_WEAK void vTaskGetInfo( TaskHandle_t xTask, TaskStatus_t * pxTaskStatus, BaseType_t xGetFreeStackSpace, eTaskState eState )
    {
        ( void ) xGetFreeStackSpace;
        struct tskTaskControlBlock * t = self( xTask );

        fill_status( t, pxTaskStatus );
        if( eState != eInvalid )
        {
            pxTaskStatus->eCurrentState = eState;
        }
    }

    FAKE_WEAK UBaseType_t uxTaskGetSystemState( TaskStatus_t * const pxTaskStatusArray, const UBaseType_t uxArraySize,
                                                configRUN_TIME_COUNTER_TYPE * const pulTotalRunTime )
    {
        UBaseType_t n = 0;

        for( int i = 0; ( i < MAX_TASKS ) && ( n < uxArraySize ); i++ )
        {
            if( live[ i ] != NULL )
            {
                fill_status( live[ i ], &pxTaskStatusArray[ n++ ] );
            }
        }
        if( pulTotalRunTime != NULL )
        {
            *pulTotalRunTime = 0;
        }
        return n;
    }

    FAKE_WEAK UBaseType_t uxTaskCallForEachTask( TaskStatusCallbackFunction_t pxCallback, void * pvContext, configRUN_TIME_COUNTER_TYPE * const pulTotalRunTime )
    {
        UBaseType_t n = 0;

        for( int i = 0; i < MAX_TASKS; i++ )
        {
            if( live[ i ] != NULL )
            {
                pxCallback( live[ i ], live[ i ]->state, pvContext );
                n++;
            }
        }
        if( pulTotalRunTime != NULL )
        {
            *pulTotalRunTime = 0;
        }
        return n;
    }
#endif /* if ( configUSE_TRACE_FACILITY == 1 ) */

/* ---- task notifications ---- */

#if ( configUSE_TASK_NOTIFICATIONS == 1 )
    FAKE_WEAK BaseType_t xTaskGenericNotify( TaskHandle_t xTaskToNotify, UBaseType_t uxIndexToNotify, uint32_t ulValue,
                                             eNotifyAction eAction, uint32_t * pulPreviousNotificationValue )
    {
        struct tskTaskControlBlock * t = self( xTaskToNotify );

        configASSERT( uxIndexToNotify < configTASK_NOTIFICATION_ARRAY_ENTRIES );
        if( uxIndexToNotify >= configTASK_NOTIFICATION_ARRAY_ENTRIES )
        {
            return pdFAIL;
        }
        if( pulPreviousNotificationValue != NULL )
        {
            *pulPreviousNotificationValue = t->notify_val[ uxIndexToNotify ];
        }
        switch( eAction )
        {
            case eSetBits:
                t->notify_val[ uxIndexToNotify ] |= ulValue;
                break;

            case eIncrement:
                t->notify_val[ uxIndexToNotify ]++;
                break;

            case eSetValueWithOverwrite:
                t->notify_val[ uxIndexToNotify ] = ulValue;
                break;

            case eSetValueWithoutOverwrite:
                if( t->notify_pending[ uxIndexToNotify ] )
                {
                    return pdFAIL;
                }
                t->notify_val[ uxIndexToNotify ] = ulValue;
                break;

            case eNoAction:
            default:
                break;
        }
        t->notify_pending[ uxIndexToNotify ] = 1;
        return pdPASS;
    }

    FAKE_WEAK BaseType_t xTaskGenericNotifyFromISR( TaskHandle_t xTaskToNotify, UBaseType_t uxIndexToNotify, uint32_t ulValue,
                                                    eNotifyAction eAction, uint32_t * pulPreviousNotificationValue,
                                                    BaseType_t * pxHigherPriorityTaskWoken )
    {
        if( pxHigherPriorityTaskWoken != NULL )
        {
            *pxHigherPriorityTaskWoken = pdFALSE;
        }
        return xTaskGenericNotify( xTaskToNotify, uxIndexToNotify, ulValue, eAction, pulPreviousNotificationValue );
    }

    FAKE_WEAK void vTaskGenericNotifyGiveFromISR( TaskHandle_t xTaskToNotify, UBaseType_t uxIndexToNotify,
                                                  BaseType_t * pxHigherPriorityTaskWoken )
    {
        ( void ) xTaskGenericNotifyFromISR( xTaskToNotify, uxIndexToNotify, 0, eIncrement, NULL, pxHigherPriorityTaskWoken );
    }

    FAKE_WEAK BaseType_t xTaskGenericNotifyWait( UBaseType_t uxIndexToWaitOn, uint32_t ulBitsToClearOnEntry,
                                                 uint32_t ulBitsToClearOnExit, uint32_t * pulNotificationValue,
                                                 TickType_t xTicksToWait )
    {
        struct tskTaskControlBlock * t = current;

        configASSERT( uxIndexToWaitOn < configTASK_NOTIFICATION_ARRAY_ENTRIES );
        if( !t->notify_pending[ uxIndexToWaitOn ] )
        {
            t->notify_val[ uxIndexToWaitOn ] &= ~ulBitsToClearOnEntry;
            block( xTicksToWait );
            if( !t->notify_pending[ uxIndexToWaitOn ] )
            {
                return pdFALSE;
            }
        }
        if( pulNotificationValue != NULL )
        {
            *pulNotificationValue = t->notify_val[ uxIndexToWaitOn ];
        }
        t->notify_val[ uxIndexToWaitOn ] &= ~ulBitsToClearOnExit;
        t->notify_pending[ uxIndexToWaitOn ] = 0;
        return pdTRUE;
    }

    FAKE_WEAK uint32_t ulTaskGenericNotifyTake( UBaseType_t uxIndexToWaitOn, BaseType_t xClearCountOnExit, TickType_t xTicksToWait )
    {
        struct tskTaskControlBlock * t = current;

        configASSERT( uxIndexToWaitOn < configTASK_NOTIFICATION_ARRAY_ENTRIES );
        if( t->notify_val[ uxIndexToWaitOn ] == 0 )
        {
            block( xTicksToWait );
            if( t->notify_val[ uxIndexToWaitOn ] == 0 )
            {
                return 0;
            }
        }
        uint32_t ret = t->notify_val[ uxIndexToWaitOn ];
        t->notify_val[ uxIndexToWaitOn ] = ( xClearCountOnExit != pdFALSE ) ? 0 : ret - 1;
        t->notify_pending[ uxIndexToWaitOn ] = 0;
        return ret;
    }

    FAKE_WEAK BaseType_t xTaskGenericNotifyStateClear( TaskHandle_t xTask, UBaseType_t uxIndexToClear )
    {
        struct tskTaskControlBlock * t = self( xTask );
        BaseType_t was = t->notify_pending[ uxIndexToClear ];

        t->notify_pending[ uxIndexToClear ] = 0;
        return was ? pdPASS : pdFAIL;
    }

    FAKE_WEAK uint32_t ulTaskGenericNotifyValueClear( TaskHandle_t xTask, UBaseType_t uxIndexToClear, uint32_t ulBitsToClear )
    {
        struct tskTaskControlBlock * t = self( xTask );
        uint32_t before = t->notify_val[ uxIndexToClear ];

        t->notify_val[ uxIndexToClear ] &= ~ulBitsToClear;
        return before;
    }
#endif /* if ( configUSE_TASK_NOTIFICATIONS == 1 ) */
