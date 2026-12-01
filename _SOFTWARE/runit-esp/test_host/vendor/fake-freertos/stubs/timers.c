#include <string.h>
#include "FreeRTOS.h"
#include "task.h"
#include "timers.h"
#include "fake_freertos.h"

#if ( configUSE_TIMERS == 1 )

    #define MAX_TIMERS    32

struct tmrTimerControl
{
    const char * name;
    TickType_t period;
    TickType_t expiry;
    BaseType_t autoreload;
    int active;
    int dynamic;
    void * id;
    TimerCallbackFunction_t cb;
    UBaseType_t number;
};
_Static_assert( sizeof( struct tmrTimerControl ) <= sizeof( StaticTimer_t ),
                "StaticTimer_t is too small for the timer model; shrink struct tmrTimerControl" );

static struct tmrTimerControl * timers[ MAX_TIMERS ];

void fake_timers_reset( void )
{
    for( int i = 0; i < MAX_TIMERS; i++ )
    {
        if( ( timers[ i ] != NULL ) && timers[ i ]->dynamic )
        {
            vPortFree( timers[ i ] );
        }
        timers[ i ] = NULL;
    }
}

/* Called by fake_tick_advance() once per tick. */
void fake_timers_tick( TickType_t now )
{
    for( int i = 0; i < MAX_TIMERS; i++ )
    {
        struct tmrTimerControl * t = timers[ i ];

        if( ( t != NULL ) && t->active && ( ( int32_t ) ( now - t->expiry ) >= 0 ) )
        {
            if( t->autoreload )
            {
                t->expiry += t->period;
            }
            else
            {
                t->active = 0;
            }
            if( t->cb != NULL )
            {
                t->cb( t );
            }
        }
    }
}

static struct tmrTimerControl * setup( struct tmrTimerControl * t, const char * name, TickType_t period,
                                       BaseType_t autoreload, void * id, TimerCallbackFunction_t cb )
{
    for( int i = 0; i < MAX_TIMERS; i++ )
    {
        if( timers[ i ] == NULL )
        {
            memset( t, 0, sizeof( *t ) );
            t->name = name;
            t->period = period;
            t->autoreload = autoreload;
            t->id = id;
            t->cb = cb;
            timers[ i ] = t;
            return t;
        }
    }
    return NULL;
}

    #if ( configSUPPORT_DYNAMIC_ALLOCATION == 1 )
        FAKE_WEAK TimerHandle_t xTimerCreate( const char * const pcTimerName, const TickType_t xTimerPeriodInTicks,
                                              const BaseType_t xAutoReload, void * const pvTimerID,
                                              TimerCallbackFunction_t pxCallbackFunction )
        {
            if( xTimerPeriodInTicks == 0 )
            {
                return NULL;
            }

            struct tmrTimerControl * t = pvPortMalloc( sizeof( *t ) );

            if( t == NULL )
            {
                return NULL;
            }
            if( setup( t, pcTimerName, xTimerPeriodInTicks, xAutoReload, pvTimerID, pxCallbackFunction ) == NULL )
            {
                vPortFree( t );
                return NULL;
            }
            t->dynamic = 1;
            return t;
        }
    #endif /* if ( configSUPPORT_DYNAMIC_ALLOCATION == 1 ) */

    #if ( configSUPPORT_STATIC_ALLOCATION == 1 )
        FAKE_WEAK TimerHandle_t xTimerCreateStatic( const char * const pcTimerName, const TickType_t xTimerPeriodInTicks,
                                                    const BaseType_t xAutoReload, void * const pvTimerID,
                                                    TimerCallbackFunction_t pxCallbackFunction, StaticTimer_t * pxTimerBuffer )
        {
            if( ( xTimerPeriodInTicks == 0 ) || ( pxTimerBuffer == NULL ) )
            {
                return NULL;
            }
            return setup( ( struct tmrTimerControl * ) pxTimerBuffer, pcTimerName, xTimerPeriodInTicks, xAutoReload,
                          pvTimerID, pxCallbackFunction );
        }

        FAKE_WEAK BaseType_t xTimerGetStaticBuffer( TimerHandle_t xTimer, StaticTimer_t ** ppxTimerBuffer )
        {
            if( xTimer->dynamic )
            {
                return pdFALSE;
            }
            *ppxTimerBuffer = ( StaticTimer_t * ) xTimer;
            return pdTRUE;
        }
    #endif /* if ( configSUPPORT_STATIC_ALLOCATION == 1 ) */

static BaseType_t command( TimerHandle_t t, BaseType_t cmd, TickType_t value, BaseType_t * const woken )
{
    if( woken != NULL )
    {
        *woken = pdFALSE;
    }
    if( t == NULL )
    {
        return pdFAIL;
    }
    switch( cmd )
    {
        case tmrCOMMAND_START:
        case tmrCOMMAND_START_DONT_TRACE:
        case tmrCOMMAND_START_FROM_ISR:
        case tmrCOMMAND_RESET:
        case tmrCOMMAND_RESET_FROM_ISR:
            t->active = 1;
            t->expiry = xTaskGetTickCount() + t->period;
            break;

        case tmrCOMMAND_STOP:
        case tmrCOMMAND_STOP_FROM_ISR:
            t->active = 0;
            break;

        case tmrCOMMAND_CHANGE_PERIOD:
        case tmrCOMMAND_CHANGE_PERIOD_FROM_ISR:
            if( value == 0 )
            {
                return pdFAIL;
            }
            t->period = value;
            t->active = 1;
            t->expiry = xTaskGetTickCount() + t->period;
            break;

        case tmrCOMMAND_DELETE:
            for( int i = 0; i < MAX_TIMERS; i++ )
            {
                if( timers[ i ] == t )
                {
                    timers[ i ] = NULL;
                }
            }
            if( t->dynamic )
            {
                vPortFree( t );
            }
            break;

        case tmrCOMMAND_EXECUTE_CALLBACK:
        case tmrCOMMAND_EXECUTE_CALLBACK_FROM_ISR:
            return pdPASS;

        default:
            return pdFAIL;
    }
    return pdPASS;
}

FAKE_WEAK BaseType_t xTimerGenericCommandFromTask( TimerHandle_t xTimer, const BaseType_t xCommandID, const TickType_t xOptionalValue,
                                                   BaseType_t * const pxHigherPriorityTaskWoken, const TickType_t xTicksToWait )
{
    ( void ) xTicksToWait; /* the command takes effect at once: there is no timer task or command queue */
    return command( xTimer, xCommandID, xOptionalValue, pxHigherPriorityTaskWoken );
}

FAKE_WEAK BaseType_t xTimerGenericCommandFromISR( TimerHandle_t xTimer, const BaseType_t xCommandID, const TickType_t xOptionalValue,
                                                  BaseType_t * const pxHigherPriorityTaskWoken, const TickType_t xTicksToWait )
{
    ( void ) xTicksToWait;
    return command( xTimer, xCommandID, xOptionalValue, pxHigherPriorityTaskWoken );
}

FAKE_WEAK BaseType_t xTimerIsTimerActive( TimerHandle_t xTimer )
{
    return ( xTimer != NULL ) && xTimer->active;
}

FAKE_WEAK void * pvTimerGetTimerID( const TimerHandle_t xTimer )
{
    return xTimer->id;
}

FAKE_WEAK void vTimerSetTimerID( TimerHandle_t xTimer, void * pvNewID )
{
    xTimer->id = pvNewID;
}

FAKE_WEAK const char * pcTimerGetName( TimerHandle_t xTimer )
{
    return xTimer->name;
}

FAKE_WEAK TickType_t xTimerGetPeriod( TimerHandle_t xTimer )
{
    return xTimer->period;
}

FAKE_WEAK TickType_t xTimerGetExpiryTime( TimerHandle_t xTimer )
{
    return xTimer->expiry;
}

FAKE_WEAK void vTimerSetReloadMode( TimerHandle_t xTimer, const BaseType_t xAutoReload )
{
    xTimer->autoreload = xAutoReload;
}

FAKE_WEAK BaseType_t xTimerGetReloadMode( TimerHandle_t xTimer )
{
    return xTimer->autoreload;
}

FAKE_WEAK UBaseType_t uxTimerGetReloadMode( TimerHandle_t xTimer )
{
    return ( UBaseType_t ) xTimer->autoreload;
}

FAKE_WEAK UBaseType_t uxTimerGetTimerNumber( TimerHandle_t xTimer )
{
    return xTimer->number;
}

FAKE_WEAK void vTimerSetTimerNumber( TimerHandle_t xTimer, UBaseType_t uxTimerNumber )
{
    xTimer->number = uxTimerNumber;
}

FAKE_WEAK TaskHandle_t xTimerGetTimerDaemonTaskHandle( void )
{
    return NULL; /* no timer task exists */
}

    #if ( INCLUDE_xTimerPendFunctionCall == 1 )
        FAKE_WEAK BaseType_t xTimerPendFunctionCall( PendedFunction_t xFunctionToPend, void * pvParameter1,
                                                     uint32_t ulParameter2, TickType_t xTicksToWait )
        {
            ( void ) xTicksToWait;
            xFunctionToPend( pvParameter1, ulParameter2 ); /* runs at once instead of in the timer task */
            return pdPASS;
        }

        FAKE_WEAK BaseType_t xTimerPendFunctionCallFromISR( PendedFunction_t xFunctionToPend, void * pvParameter1,
                                                            uint32_t ulParameter2, BaseType_t * pxHigherPriorityTaskWoken )
        {
            if( pxHigherPriorityTaskWoken != NULL )
            {
                *pxHigherPriorityTaskWoken = pdFALSE;
            }
            return xTimerPendFunctionCall( xFunctionToPend, pvParameter1, ulParameter2, 0 );
        }
    #endif /* if ( INCLUDE_xTimerPendFunctionCall == 1 ) */

#endif /* if ( configUSE_TIMERS == 1 ) */
