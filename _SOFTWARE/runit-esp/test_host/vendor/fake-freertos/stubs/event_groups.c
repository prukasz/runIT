#include "FreeRTOS.h"
#include "task.h"
#include "event_groups.h"
#include "fake_freertos.h"

#if ( configUSE_EVENT_GROUPS == 1 )

    #if ( configTICK_TYPE_WIDTH_IN_BITS == TICK_TYPE_WIDTH_16_BITS )
        #define CONTROL_BYTES    0xff00UL
    #elif ( configTICK_TYPE_WIDTH_IN_BITS == TICK_TYPE_WIDTH_32_BITS )
        #define CONTROL_BYTES    0xff000000UL
    #else
        #define CONTROL_BYTES    0xff00000000000000ULL
    #endif

struct EventGroup_t
{
    EventBits_t bits;
    int dynamic;
    UBaseType_t number;
};
_Static_assert( sizeof( struct EventGroup_t ) <= sizeof( StaticEventGroup_t ),
                "StaticEventGroup_t is too small for the event group model; shrink struct EventGroup_t" );

static int satisfied( EventBits_t bits, EventBits_t want, BaseType_t all )
{
    return all ? ( ( bits & want ) == want ) : ( ( bits & want ) != 0 );
}

    #if ( configSUPPORT_DYNAMIC_ALLOCATION == 1 )
        FAKE_WEAK EventGroupHandle_t xEventGroupCreate( void )
        {
            struct EventGroup_t * g = pvPortMalloc( sizeof( *g ) );

            if( g != NULL )
            {
                g->bits = 0;
                g->dynamic = 1;
                g->number = 0;
            }
            return ( EventGroupHandle_t ) g;
        }
    #endif

    #if ( configSUPPORT_STATIC_ALLOCATION == 1 )
        FAKE_WEAK EventGroupHandle_t xEventGroupCreateStatic( StaticEventGroup_t * pxEventGroupBuffer )
        {
            struct EventGroup_t * g = ( struct EventGroup_t * ) pxEventGroupBuffer;

            if( g != NULL )
            {
                g->bits = 0;
                g->dynamic = 0;
                g->number = 0;
            }
            return ( EventGroupHandle_t ) g;
        }

        FAKE_WEAK BaseType_t xEventGroupGetStaticBuffer( EventGroupHandle_t xEventGroup, StaticEventGroup_t ** ppxEventGroupBuffer )
        {
            struct EventGroup_t * g = ( struct EventGroup_t * ) xEventGroup;

            if( g->dynamic )
            {
                return pdFALSE;
            }
            *ppxEventGroupBuffer = ( StaticEventGroup_t * ) g;
            return pdTRUE;
        }
    #endif /* if ( configSUPPORT_STATIC_ALLOCATION == 1 ) */

FAKE_WEAK EventBits_t xEventGroupWaitBits( EventGroupHandle_t xEventGroup, const EventBits_t uxBitsToWaitFor,
                                           const BaseType_t xClearOnExit, const BaseType_t xWaitForAllBits, TickType_t xTicksToWait )
{
    struct EventGroup_t * g = ( struct EventGroup_t * ) xEventGroup;

    configASSERT( ( uxBitsToWaitFor & CONTROL_BYTES ) == 0 );
    configASSERT( uxBitsToWaitFor != 0 );
    if( !satisfied( g->bits, uxBitsToWaitFor, xWaitForAllBits ) && ( xTicksToWait != 0 ) && ( xTicksToWait != portMAX_DELAY ) )
    {
        fake_tick_advance( xTicksToWait ); /* a timer callback may set the bits meanwhile */
    }

    EventBits_t bits = g->bits;

    if( satisfied( bits, uxBitsToWaitFor, xWaitForAllBits ) && xClearOnExit )
    {
        g->bits &= ~uxBitsToWaitFor;
    }
    return bits;
}

FAKE_WEAK EventBits_t xEventGroupClearBits( EventGroupHandle_t xEventGroup, const EventBits_t uxBitsToClear )
{
    struct EventGroup_t * g = ( struct EventGroup_t * ) xEventGroup;
    EventBits_t before = g->bits;

    g->bits &= ~uxBitsToClear;
    return before;
}

FAKE_WEAK EventBits_t xEventGroupSetBits( EventGroupHandle_t xEventGroup, const EventBits_t uxBitsToSet )
{
    struct EventGroup_t * g = ( struct EventGroup_t * ) xEventGroup;

    configASSERT( ( uxBitsToSet & CONTROL_BYTES ) == 0 );
    g->bits |= uxBitsToSet;
    return g->bits;
}

FAKE_WEAK EventBits_t xEventGroupSync( EventGroupHandle_t xEventGroup, const EventBits_t uxBitsToSet,
                                       const EventBits_t uxBitsToWaitFor, TickType_t xTicksToWait )
{
    ( void ) xEventGroupSetBits( xEventGroup, uxBitsToSet );
    return xEventGroupWaitBits( xEventGroup, uxBitsToWaitFor, pdTRUE, pdTRUE, xTicksToWait );
}

FAKE_WEAK EventBits_t xEventGroupGetBitsFromISR( EventGroupHandle_t xEventGroup )
{
    return ( ( struct EventGroup_t * ) xEventGroup )->bits;
}

FAKE_WEAK BaseType_t xEventGroupClearBitsFromISR( EventGroupHandle_t xEventGroup, const EventBits_t uxBitsToClear )
{
    ( void ) xEventGroupClearBits( xEventGroup, uxBitsToClear );
    return pdPASS;
}

FAKE_WEAK BaseType_t xEventGroupSetBitsFromISR( EventGroupHandle_t xEventGroup, const EventBits_t uxBitsToSet,
                                                BaseType_t * pxHigherPriorityTaskWoken )
{
    if( pxHigherPriorityTaskWoken != NULL )
    {
        *pxHigherPriorityTaskWoken = pdFALSE;
    }
    ( void ) xEventGroupSetBits( xEventGroup, uxBitsToSet );
    return pdPASS;
}

FAKE_WEAK void vEventGroupDelete( EventGroupHandle_t xEventGroup )
{
    struct EventGroup_t * g = ( struct EventGroup_t * ) xEventGroup;

    if( ( g != NULL ) && g->dynamic )
    {
        vPortFree( g );
    }
}

FAKE_WEAK void vEventGroupSetBitsCallback( void * pvEventGroup, uint32_t ulBitsToSet )
{
    ( void ) xEventGroupSetBits( ( EventGroupHandle_t ) pvEventGroup, ( EventBits_t ) ulBitsToSet );
}

FAKE_WEAK void vEventGroupClearBitsCallback( void * pvEventGroup, uint32_t ulBitsToClear )
{
    ( void ) xEventGroupClearBits( ( EventGroupHandle_t ) pvEventGroup, ( EventBits_t ) ulBitsToClear );
}

    #if ( configUSE_TRACE_FACILITY == 1 )
        FAKE_WEAK UBaseType_t uxEventGroupGetNumber( void * xEventGroup )
        {
            return ( xEventGroup == NULL ) ? 0 : ( ( struct EventGroup_t * ) xEventGroup )->number;
        }

        FAKE_WEAK void vEventGroupSetNumber( void * xEventGroup, UBaseType_t uxEventGroupNumber )
        {
            ( ( struct EventGroup_t * ) xEventGroup )->number = uxEventGroupNumber;
        }
    #endif

#endif /* if ( configUSE_EVENT_GROUPS == 1 ) */
