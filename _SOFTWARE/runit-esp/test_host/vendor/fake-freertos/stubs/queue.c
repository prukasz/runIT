#include <string.h>
#include "FreeRTOS.h"
#include "task.h"
#include "queue.h"
#include "semphr.h"
#include "fake_freertos.h"

struct QueueDefinition
{
    uint8_t * buf;
    UBaseType_t len;
    UBaseType_t item;
    UBaseType_t count;
    UBaseType_t head;
    uint8_t type;
    int dyn_struct;
    int dyn_buf;
    TaskHandle_t holder;
    UBaseType_t recursive;
    UBaseType_t number;
    const char * name;
    struct QueueDefinition * set; /* the queue set this queue is a member of */
};
_Static_assert( sizeof( struct QueueDefinition ) <= sizeof( StaticQueue_t ),
                "StaticQueue_t is too small for the queue model; shrink struct QueueDefinition" );

static void block( TickType_t ticks )
{
    if( ( ticks != 0 ) && ( ticks != portMAX_DELAY ) )
    {
        fake_tick_advance( ticks );
    }
}

static int is_mutex( const struct QueueDefinition * q )
{
    return ( q->type == queueQUEUE_TYPE_MUTEX ) || ( q->type == queueQUEUE_TYPE_RECURSIVE_MUTEX );
}

static void init( struct QueueDefinition * q, UBaseType_t len, UBaseType_t item, uint8_t * buf, uint8_t type )
{
    memset( q, 0, sizeof( *q ) );
    q->len = len;
    q->item = item;
    q->buf = buf;
    q->type = type;
}

static BaseType_t put( QueueHandle_t q, const void * item, BaseType_t pos );

#if ( configUSE_MUTEXES == 1 )
    /* A mutex is created "given" (available), as in the real kernel. */
    static QueueHandle_t give_initially( QueueHandle_t q )
    {
        if( q != NULL )
        {
            ( void ) put( q, NULL, queueSEND_TO_BACK );
        }
        return q;
    }
#endif

#if ( configSUPPORT_DYNAMIC_ALLOCATION == 1 )
    FAKE_WEAK QueueHandle_t xQueueGenericCreate( const UBaseType_t uxQueueLength, const UBaseType_t uxItemSize, const uint8_t ucQueueType )
    {
        if( uxQueueLength == 0 )
        {
            return NULL;
        }

        struct QueueDefinition * q = pvPortMalloc( sizeof( *q ) );

        if( q == NULL )
        {
            return NULL;
        }

        uint8_t * buf = NULL;

        if( uxItemSize > 0 )
        {
            buf = pvPortMalloc( uxQueueLength * uxItemSize );
            if( buf == NULL )
            {
                vPortFree( q );
                return NULL;
            }
        }
        init( q, uxQueueLength, uxItemSize, buf, ucQueueType );
        q->dyn_struct = 1;
        q->dyn_buf = ( buf != NULL );
        return q;
    }
#endif /* if ( configSUPPORT_DYNAMIC_ALLOCATION == 1 ) */

#if ( configSUPPORT_STATIC_ALLOCATION == 1 )
    FAKE_WEAK QueueHandle_t xQueueGenericCreateStatic( const UBaseType_t uxQueueLength, const UBaseType_t uxItemSize,
                                                       uint8_t * pucQueueStorage, StaticQueue_t * pxStaticQueue, const uint8_t ucQueueType )
    {
        if( ( uxQueueLength == 0 ) || ( pxStaticQueue == NULL ) || ( ( uxItemSize > 0 ) && ( pucQueueStorage == NULL ) ) )
        {
            return NULL;
        }
        init( ( struct QueueDefinition * ) pxStaticQueue, uxQueueLength, uxItemSize, pucQueueStorage, ucQueueType );
        return ( QueueHandle_t ) pxStaticQueue;
    }

    FAKE_WEAK BaseType_t xQueueGenericGetStaticBuffers( QueueHandle_t xQueue, uint8_t ** ppucQueueStorage, StaticQueue_t ** ppxStaticQueue )
    {
        if( xQueue->dyn_struct )
        {
            return pdFALSE;
        }
        if( ppucQueueStorage != NULL )
        {
            *ppucQueueStorage = xQueue->buf;
        }
        *ppxStaticQueue = ( StaticQueue_t * ) xQueue;
        return pdTRUE;
    }
#endif /* if ( configSUPPORT_STATIC_ALLOCATION == 1 ) */

#if ( ( configUSE_COUNTING_SEMAPHORES == 1 ) && ( configSUPPORT_DYNAMIC_ALLOCATION == 1 ) )
    FAKE_WEAK QueueHandle_t xQueueCreateCountingSemaphore( const UBaseType_t uxMaxCount, const UBaseType_t uxInitialCount )
    {
        if( ( uxMaxCount == 0 ) || ( uxInitialCount > uxMaxCount ) )
        {
            return NULL;
        }

        QueueHandle_t q = xQueueGenericCreate( uxMaxCount, 0, queueQUEUE_TYPE_COUNTING_SEMAPHORE );

        if( q != NULL )
        {
            q->count = uxInitialCount;
        }
        return q;
    }
#endif /* if ( ( configUSE_COUNTING_SEMAPHORES == 1 ) && ( configSUPPORT_DYNAMIC_ALLOCATION == 1 ) ) */

#if ( ( configUSE_COUNTING_SEMAPHORES == 1 ) && ( configSUPPORT_STATIC_ALLOCATION == 1 ) )
    FAKE_WEAK QueueHandle_t xQueueCreateCountingSemaphoreStatic( const UBaseType_t uxMaxCount, const UBaseType_t uxInitialCount,
                                                                 StaticQueue_t * pxStaticQueue )
    {
        if( ( uxMaxCount == 0 ) || ( uxInitialCount > uxMaxCount ) )
        {
            return NULL;
        }

        QueueHandle_t q = xQueueGenericCreateStatic( uxMaxCount, 0, NULL, pxStaticQueue, queueQUEUE_TYPE_COUNTING_SEMAPHORE );

        if( q != NULL )
        {
            q->count = uxInitialCount;
        }
        return q;
    }
#endif /* if ( ( configUSE_COUNTING_SEMAPHORES == 1 ) && ( configSUPPORT_STATIC_ALLOCATION == 1 ) ) */

#if ( ( configUSE_MUTEXES == 1 ) && ( configSUPPORT_DYNAMIC_ALLOCATION == 1 ) )
    FAKE_WEAK QueueHandle_t xQueueCreateMutex( const uint8_t ucQueueType )
    {
        return give_initially( xQueueGenericCreate( 1, 0, ucQueueType ) );
    }
#endif

#if ( ( configUSE_MUTEXES == 1 ) && ( configSUPPORT_STATIC_ALLOCATION == 1 ) )
    FAKE_WEAK QueueHandle_t xQueueCreateMutexStatic( const uint8_t ucQueueType, StaticQueue_t * pxStaticQueue )
    {
        return give_initially( xQueueGenericCreateStatic( 1, 0, NULL, pxStaticQueue, ucQueueType ) );
    }
#endif

static BaseType_t put( QueueHandle_t q, const void * item, BaseType_t pos )
{
    if( ( q == NULL ) || ( ( q->item > 0 ) && ( item == NULL ) ) )
    {
        return pdFAIL;
    }
    if( q->count >= q->len )
    {
        if( ( pos != queueOVERWRITE ) || ( q->len != 1 ) )
        {
            return errQUEUE_FULL;
        }
        memcpy( q->buf, item, q->item );
        return pdPASS;
    }
    if( q->item > 0 )
    {
        UBaseType_t slot;

        if( pos == queueSEND_TO_FRONT )
        {
            q->head = ( q->head + q->len - 1 ) % q->len;
            slot = q->head;
        }
        else
        {
            slot = ( q->head + q->count ) % q->len;
        }
        memcpy( q->buf + slot * q->item, item, q->item );
    }
    q->count++;
    if( is_mutex( q ) )
    {
        q->holder = NULL;
    }
    #if ( configUSE_QUEUE_SETS == 1 )
        if( q->set != NULL )
        {
            QueueHandle_t member = q;
            ( void ) put( q->set, &member, queueSEND_TO_BACK ); /* the set learns which member has data */
        }
    #endif
    return pdPASS;
}

static BaseType_t take( QueueHandle_t q, void * out, int remove )
{
    if( ( q == NULL ) || ( q->count == 0 ) )
    {
        return pdFALSE;
    }
    if( ( q->item > 0 ) && ( out != NULL ) )
    {
        memcpy( out, q->buf + q->head * q->item, q->item );
    }
    if( remove )
    {
        if( q->item > 0 )
        {
            q->head = ( q->head + 1 ) % q->len;
        }
        q->count--;
    }
    return pdTRUE;
}

FAKE_WEAK BaseType_t xQueueGenericSend( QueueHandle_t xQueue, const void * const pvItemToQueue, TickType_t xTicksToWait,
                                        const BaseType_t xCopyPosition )
{
    BaseType_t r = put( xQueue, pvItemToQueue, xCopyPosition );

    if( ( r == errQUEUE_FULL ) && ( xQueue != NULL ) )
    {
        block( xTicksToWait ); /* the wait times out, unless a timer callback made room meanwhile */
        r = put( xQueue, pvItemToQueue, xCopyPosition );
    }
    return r;
}

FAKE_WEAK BaseType_t xQueueGenericSendFromISR( QueueHandle_t xQueue, const void * const pvItemToQueue,
                                               BaseType_t * const pxHigherPriorityTaskWoken, const BaseType_t xCopyPosition )
{
    if( pxHigherPriorityTaskWoken != NULL )
    {
        *pxHigherPriorityTaskWoken = pdFALSE;
    }
    return put( xQueue, pvItemToQueue, xCopyPosition );
}

FAKE_WEAK BaseType_t xQueueGiveFromISR( QueueHandle_t xQueue, BaseType_t * const pxHigherPriorityTaskWoken )
{
    return xQueueGenericSendFromISR( xQueue, NULL, pxHigherPriorityTaskWoken, queueSEND_TO_BACK );
}

FAKE_WEAK BaseType_t xQueueReceive( QueueHandle_t xQueue, void * const pvBuffer, TickType_t xTicksToWait )
{
    if( ( xQueue != NULL ) && ( xQueue->count == 0 ) )
    {
        block( xTicksToWait );
    }
    return take( xQueue, pvBuffer, 1 );
}

FAKE_WEAK BaseType_t xQueuePeek( QueueHandle_t xQueue, void * const pvBuffer, TickType_t xTicksToWait )
{
    if( ( xQueue != NULL ) && ( xQueue->count == 0 ) )
    {
        block( xTicksToWait );
    }
    return take( xQueue, pvBuffer, 0 );
}

FAKE_WEAK BaseType_t xQueueReceiveFromISR( QueueHandle_t xQueue, void * const pvBuffer, BaseType_t * const pxHigherPriorityTaskWoken )
{
    if( pxHigherPriorityTaskWoken != NULL )
    {
        *pxHigherPriorityTaskWoken = pdFALSE;
    }
    return take( xQueue, pvBuffer, 1 );
}

FAKE_WEAK BaseType_t xQueuePeekFromISR( QueueHandle_t xQueue, void * const pvBuffer )
{
    return take( xQueue, pvBuffer, 0 );
}

FAKE_WEAK UBaseType_t uxQueueMessagesWaiting( const QueueHandle_t xQueue )
{
    return ( xQueue != NULL ) ? xQueue->count : 0;
}

FAKE_WEAK UBaseType_t uxQueueMessagesWaitingFromISR( const QueueHandle_t xQueue )
{
    return uxQueueMessagesWaiting( xQueue );
}

FAKE_WEAK UBaseType_t uxQueueSpacesAvailable( const QueueHandle_t xQueue )
{
    return ( xQueue != NULL ) ? xQueue->len - xQueue->count : 0;
}

FAKE_WEAK BaseType_t xQueueIsQueueEmptyFromISR( const QueueHandle_t xQueue )
{
    return uxQueueMessagesWaiting( xQueue ) == 0;
}

FAKE_WEAK BaseType_t xQueueIsQueueFullFromISR( const QueueHandle_t xQueue )
{
    return ( xQueue != NULL ) && ( xQueue->count >= xQueue->len );
}

FAKE_WEAK BaseType_t xQueueGenericReset( QueueHandle_t xQueue, BaseType_t xNewQueue )
{
    ( void ) xNewQueue;
    if( xQueue == NULL )
    {
        return pdFAIL;
    }
    xQueue->count = 0;
    xQueue->head = 0;
    xQueue->holder = NULL;
    xQueue->recursive = 0;
    return pdPASS;
}

FAKE_WEAK void vQueueDelete( QueueHandle_t xQueue )
{
    if( xQueue == NULL )
    {
        return;
    }
    if( xQueue->dyn_buf )
    {
        vPortFree( xQueue->buf );
    }
    if( xQueue->dyn_struct )
    {
        vPortFree( xQueue );
    }
}

FAKE_WEAK UBaseType_t uxQueueGetQueueItemSize( QueueHandle_t xQueue )
{
    return xQueue->item;
}

FAKE_WEAK UBaseType_t uxQueueGetQueueLength( QueueHandle_t xQueue )
{
    return xQueue->len;
}

FAKE_WEAK uint8_t ucQueueGetQueueType( QueueHandle_t xQueue )
{
    return xQueue->type;
}

FAKE_WEAK UBaseType_t uxQueueGetQueueNumber( QueueHandle_t xQueue )
{
    return xQueue->number;
}

FAKE_WEAK void vQueueSetQueueNumber( QueueHandle_t xQueue, UBaseType_t uxQueueNumber )
{
    xQueue->number = uxQueueNumber;
}

#if ( configQUEUE_REGISTRY_SIZE > 0 )
    FAKE_WEAK void vQueueAddToRegistry( QueueHandle_t xQueue, const char * pcQueueName )
    {
        xQueue->name = pcQueueName;
    }

    FAKE_WEAK void vQueueUnregisterQueue( QueueHandle_t xQueue )
    {
        xQueue->name = NULL;
    }

    FAKE_WEAK const char * pcQueueGetName( QueueHandle_t xQueue )
    {
        return xQueue->name;
    }
#endif /* if ( configQUEUE_REGISTRY_SIZE > 0 ) */

/* ---- semaphores and mutexes ---- */

FAKE_WEAK BaseType_t xQueueSemaphoreTake( QueueHandle_t xQueue, TickType_t xTicksToWait )
{
    if( ( xQueue != NULL ) && ( xQueue->count == 0 ) )
    {
        block( xTicksToWait );
    }

    BaseType_t r = take( xQueue, NULL, 1 );

    if( ( r == pdTRUE ) && is_mutex( xQueue ) )
    {
        xQueue->holder = xTaskGetCurrentTaskHandle();
    }
    return r;
}

#if ( configUSE_RECURSIVE_MUTEXES == 1 )
    FAKE_WEAK BaseType_t xQueueTakeMutexRecursive( QueueHandle_t xMutex, TickType_t xTicksToWait )
    {
        if( ( xMutex != NULL ) && ( xMutex->count == 0 ) && ( xMutex->holder == xTaskGetCurrentTaskHandle() ) )
        {
            xMutex->recursive++;
            return pdPASS;
        }

        BaseType_t r = xQueueSemaphoreTake( xMutex, xTicksToWait );

        if( r == pdTRUE )
        {
            xMutex->recursive = 1;
        }
        return r;
    }

    FAKE_WEAK BaseType_t xQueueGiveMutexRecursive( QueueHandle_t xMutex )
    {
        if( ( xMutex == NULL ) || ( xMutex->count != 0 ) || ( xMutex->holder != xTaskGetCurrentTaskHandle() ) )
        {
            return pdFAIL;
        }
        if( --xMutex->recursive > 0 )
        {
            return pdPASS;
        }
        return put( xMutex, NULL, queueSEND_TO_BACK );
    }
#endif /* if ( configUSE_RECURSIVE_MUTEXES == 1 ) */

#if ( ( configUSE_MUTEXES == 1 ) && ( INCLUDE_xSemaphoreGetMutexHolder == 1 ) )
    FAKE_WEAK TaskHandle_t xQueueGetMutexHolder( QueueHandle_t xSemaphore )
    {
        return ( ( xSemaphore != NULL ) && ( xSemaphore->count == 0 ) ) ? xSemaphore->holder : NULL;
    }

    FAKE_WEAK TaskHandle_t xQueueGetMutexHolderFromISR( QueueHandle_t xSemaphore )
    {
        return xQueueGetMutexHolder( xSemaphore );
    }
#endif

/* ---- queue sets ---- */

#if ( configUSE_QUEUE_SETS == 1 )
    FAKE_WEAK QueueSetHandle_t xQueueCreateSet( const UBaseType_t uxEventQueueLength )
    {
        return xQueueGenericCreate( uxEventQueueLength, sizeof( QueueHandle_t ), queueQUEUE_TYPE_SET );
    }

    #if ( configSUPPORT_STATIC_ALLOCATION == 1 )
        FAKE_WEAK QueueSetHandle_t xQueueCreateSetStatic( const UBaseType_t uxEventQueueLength, uint8_t * pucQueueStorage,
                                                          StaticQueue_t * pxStaticQueue )
        {
            return xQueueGenericCreateStatic( uxEventQueueLength, sizeof( QueueHandle_t ), pucQueueStorage, pxStaticQueue,
                                              queueQUEUE_TYPE_SET );
        }
    #endif

    FAKE_WEAK BaseType_t xQueueAddToSet( QueueSetMemberHandle_t xQueueOrSemaphore, QueueSetHandle_t xQueueSet )
    {
        if( ( xQueueOrSemaphore->set != NULL ) || ( xQueueOrSemaphore->count != 0 ) )
        {
            return pdFAIL; /* already in a set, or not empty: same rules as the real kernel */
        }
        xQueueOrSemaphore->set = xQueueSet;
        return pdPASS;
    }

    FAKE_WEAK BaseType_t xQueueRemoveFromSet( QueueSetMemberHandle_t xQueueOrSemaphore, QueueSetHandle_t xQueueSet )
    {
        if( ( xQueueOrSemaphore->set != xQueueSet ) || ( xQueueOrSemaphore->count != 0 ) )
        {
            return pdFAIL;
        }
        xQueueOrSemaphore->set = NULL;
        return pdPASS;
    }

    FAKE_WEAK QueueSetMemberHandle_t xQueueSelectFromSet( QueueSetHandle_t xQueueSet, const TickType_t xTicksToWait )
    {
        QueueSetMemberHandle_t member = NULL;

        ( void ) xQueueReceive( xQueueSet, &member, xTicksToWait );
        return member;
    }

    FAKE_WEAK QueueSetMemberHandle_t xQueueSelectFromSetFromISR( QueueSetHandle_t xQueueSet )
    {
        QueueSetMemberHandle_t member = NULL;

        ( void ) xQueueReceiveFromISR( xQueueSet, &member, NULL );
        return member;
    }
#endif /* if ( configUSE_QUEUE_SETS == 1 ) */
