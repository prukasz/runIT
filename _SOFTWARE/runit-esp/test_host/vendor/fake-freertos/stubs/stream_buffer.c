#include <string.h>
#include "FreeRTOS.h"
#include "task.h"
#include "stream_buffer.h"
#include "message_buffer.h"
#include "fake_freertos.h"

#if ( configUSE_STREAM_BUFFERS == 1 )

    #define HEADER    sizeof( configMESSAGE_BUFFER_LENGTH_TYPE )

struct StreamBufferDef_t
{
    uint8_t * buf;
    size_t size;
    size_t head;
    size_t count;
    size_t trigger;
    StreamBufferCallbackFunction_t send_cb;
    StreamBufferCallbackFunction_t recv_cb;
    uint32_t number;       /* kept small: the whole struct must fit the real StaticStreamBuffer_t */
    uint32_t notify_index;
    uint8_t type;          /* sbTYPE_STREAM_BUFFER / sbTYPE_MESSAGE_BUFFER / sbTYPE_STREAM_BATCHING_BUFFER */
    uint8_t dyn_struct;
    uint8_t dyn_buf;
};
_Static_assert( sizeof( struct StreamBufferDef_t ) <= sizeof( StaticStreamBuffer_t ),
                "StaticStreamBuffer_t is too small for the stream buffer model; shrink struct StreamBufferDef_t" );

static void put_bytes( struct StreamBufferDef_t * s, const uint8_t * p, size_t n )
{
    for( size_t i = 0; i < n; i++ )
    {
        s->buf[ ( s->head + s->count + i ) % s->size ] = p[ i ];
    }
    s->count += n;
}

static void get_bytes( struct StreamBufferDef_t * s, uint8_t * p, size_t n, int remove )
{
    for( size_t i = 0; i < n; i++ )
    {
        p[ i ] = s->buf[ ( s->head + i ) % s->size ];
    }
    if( remove )
    {
        s->head = ( s->head + n ) % s->size;
        s->count -= n;
    }
}

static void block( TickType_t ticks )
{
    if( ( ticks != 0 ) && ( ticks != portMAX_DELAY ) )
    {
        fake_tick_advance( ticks );
    }
}

static void notify( struct StreamBufferDef_t * s, StreamBufferCallbackFunction_t cb, BaseType_t from_isr, BaseType_t * woken )
{
    if( woken != NULL )
    {
        *woken = pdFALSE;
    }
    if( cb != NULL )
    {
        cb( ( StreamBufferHandle_t ) s, from_isr, woken );
    }
}

static void init( struct StreamBufferDef_t * s, uint8_t * buf, size_t size, size_t trigger, BaseType_t type,
                  StreamBufferCallbackFunction_t send_cb, StreamBufferCallbackFunction_t recv_cb )
{
    memset( s, 0, sizeof( *s ) );
    s->buf = buf;
    s->size = size;
    s->trigger = ( trigger == 0 ) ? 1 : trigger;
    s->type = ( uint8_t ) type;
    s->send_cb = send_cb;
    s->recv_cb = recv_cb;
}

    #if ( configSUPPORT_DYNAMIC_ALLOCATION == 1 )
        FAKE_WEAK StreamBufferHandle_t xStreamBufferGenericCreate( size_t xBufferSizeBytes, size_t xTriggerLevelBytes, BaseType_t xStreamBufferType,
                                                                   StreamBufferCallbackFunction_t pxSendCompletedCallback,
                                                                   StreamBufferCallbackFunction_t pxReceiveCompletedCallback )
        {
            if( xBufferSizeBytes == 0 )
            {
                return NULL;
            }

            struct StreamBufferDef_t * s = pvPortMalloc( sizeof( *s ) );

            if( s == NULL )
            {
                return NULL;
            }

            uint8_t * buf = pvPortMalloc( xBufferSizeBytes );

            if( buf == NULL )
            {
                vPortFree( s );
                return NULL;
            }
            init( s, buf, xBufferSizeBytes, xTriggerLevelBytes, xStreamBufferType, pxSendCompletedCallback, pxReceiveCompletedCallback );
            s->dyn_struct = s->dyn_buf = 1;
            return ( StreamBufferHandle_t ) s;
        }
    #endif /* if ( configSUPPORT_DYNAMIC_ALLOCATION == 1 ) */

    #if ( configSUPPORT_STATIC_ALLOCATION == 1 )
        FAKE_WEAK StreamBufferHandle_t xStreamBufferGenericCreateStatic( size_t xBufferSizeBytes, size_t xTriggerLevelBytes,
                                                                         BaseType_t xStreamBufferType,
                                                                         uint8_t * const pucStreamBufferStorageArea,
                                                                         StaticStreamBuffer_t * const pxStaticStreamBuffer,
                                                                         StreamBufferCallbackFunction_t pxSendCompletedCallback,
                                                                         StreamBufferCallbackFunction_t pxReceiveCompletedCallback )
        {
            if( ( xBufferSizeBytes == 0 ) || ( pucStreamBufferStorageArea == NULL ) || ( pxStaticStreamBuffer == NULL ) )
            {
                return NULL;
            }
            init( ( struct StreamBufferDef_t * ) pxStaticStreamBuffer, pucStreamBufferStorageArea, xBufferSizeBytes, xTriggerLevelBytes,
                  xStreamBufferType, pxSendCompletedCallback, pxReceiveCompletedCallback );
            return ( StreamBufferHandle_t ) pxStaticStreamBuffer;
        }

        FAKE_WEAK BaseType_t xStreamBufferGetStaticBuffers( StreamBufferHandle_t xStreamBuffer, uint8_t ** ppucStreamBufferStorageArea,
                                                            StaticStreamBuffer_t ** ppxStaticStreamBuffer )
        {
            struct StreamBufferDef_t * s = ( struct StreamBufferDef_t * ) xStreamBuffer;

            if( s->dyn_struct )
            {
                return pdFALSE;
            }
            *ppucStreamBufferStorageArea = s->buf;
            *ppxStaticStreamBuffer = ( StaticStreamBuffer_t * ) s;
            return pdTRUE;
        }
    #endif /* if ( configSUPPORT_STATIC_ALLOCATION == 1 ) */

static size_t do_send( struct StreamBufferDef_t * s, const void * data, size_t len )
{
    size_t room = s->size - s->count;

    if( s->type == sbTYPE_MESSAGE_BUFFER )
    {
        if( ( len == 0 ) || ( room < HEADER + len ) )
        {
            return 0; /* a message is stored whole or not at all */
        }
        configMESSAGE_BUFFER_LENGTH_TYPE l = ( configMESSAGE_BUFFER_LENGTH_TYPE ) len;
        put_bytes( s, ( const uint8_t * ) &l, HEADER );
    }
    else if( len > room )
    {
        len = room;
    }
    put_bytes( s, data, len );
    return len;
}

static size_t do_receive( struct StreamBufferDef_t * s, void * data, size_t max )
{
    if( s->count == 0 )
    {
        return 0;
    }
    if( s->type == sbTYPE_MESSAGE_BUFFER )
    {
        configMESSAGE_BUFFER_LENGTH_TYPE len;

        get_bytes( s, ( uint8_t * ) &len, HEADER, 0 );
        if( len > max )
        {
            return 0; /* the message stays queued */
        }
        s->head = ( s->head + HEADER ) % s->size;
        s->count -= HEADER;
        get_bytes( s, data, len, 1 );
        return len;
    }

    size_t n = ( s->count < max ) ? s->count : max;

    get_bytes( s, data, n, 1 );
    return n;
}

FAKE_WEAK size_t xStreamBufferSend( StreamBufferHandle_t xStreamBuffer, const void * pvTxData, size_t xDataLengthBytes, TickType_t xTicksToWait )
{
    struct StreamBufferDef_t * s = ( struct StreamBufferDef_t * ) xStreamBuffer;
    size_t n = do_send( s, pvTxData, xDataLengthBytes );

    if( ( n == 0 ) && ( xDataLengthBytes != 0 ) )
    {
        block( xTicksToWait );
        n = do_send( s, pvTxData, xDataLengthBytes );
    }
    if( n != 0 )
    {
        notify( s, s->send_cb, pdFALSE, NULL );
    }
    return n;
}

FAKE_WEAK size_t xStreamBufferSendFromISR( StreamBufferHandle_t xStreamBuffer, const void * pvTxData, size_t xDataLengthBytes,
                                           BaseType_t * const pxHigherPriorityTaskWoken )
{
    struct StreamBufferDef_t * s = ( struct StreamBufferDef_t * ) xStreamBuffer;
    size_t n = do_send( s, pvTxData, xDataLengthBytes );

    if( pxHigherPriorityTaskWoken != NULL )
    {
        *pxHigherPriorityTaskWoken = pdFALSE;
    }
    if( n != 0 )
    {
        notify( s, s->send_cb, pdTRUE, pxHigherPriorityTaskWoken );
    }
    return n;
}

FAKE_WEAK size_t xStreamBufferReceive( StreamBufferHandle_t xStreamBuffer, void * pvRxData, size_t xBufferLengthBytes, TickType_t xTicksToWait )
{
    struct StreamBufferDef_t * s = ( struct StreamBufferDef_t * ) xStreamBuffer;

    if( s->count == 0 )
    {
        block( xTicksToWait );
    }

    size_t n = do_receive( s, pvRxData, xBufferLengthBytes );

    if( n != 0 )
    {
        notify( s, s->recv_cb, pdFALSE, NULL );
    }
    return n;
}

FAKE_WEAK size_t xStreamBufferReceiveFromISR( StreamBufferHandle_t xStreamBuffer, void * pvRxData, size_t xBufferLengthBytes,
                                              BaseType_t * const pxHigherPriorityTaskWoken )
{
    struct StreamBufferDef_t * s = ( struct StreamBufferDef_t * ) xStreamBuffer;
    size_t n = do_receive( s, pvRxData, xBufferLengthBytes );

    if( pxHigherPriorityTaskWoken != NULL )
    {
        *pxHigherPriorityTaskWoken = pdFALSE;
    }
    if( n != 0 )
    {
        notify( s, s->recv_cb, pdTRUE, pxHigherPriorityTaskWoken );
    }
    return n;
}

FAKE_WEAK BaseType_t xStreamBufferSendCompletedFromISR( StreamBufferHandle_t xStreamBuffer, BaseType_t * pxHigherPriorityTaskWoken )
{
    ( void ) xStreamBuffer;
    if( pxHigherPriorityTaskWoken != NULL )
    {
        *pxHigherPriorityTaskWoken = pdFALSE;
    }
    return pdFALSE;
}

FAKE_WEAK BaseType_t xStreamBufferReceiveCompletedFromISR( StreamBufferHandle_t xStreamBuffer, BaseType_t * pxHigherPriorityTaskWoken )
{
    return xStreamBufferSendCompletedFromISR( xStreamBuffer, pxHigherPriorityTaskWoken );
}

FAKE_WEAK size_t xStreamBufferBytesAvailable( StreamBufferHandle_t xStreamBuffer )
{
    return ( ( struct StreamBufferDef_t * ) xStreamBuffer )->count;
}

FAKE_WEAK size_t xStreamBufferSpacesAvailable( StreamBufferHandle_t xStreamBuffer )
{
    struct StreamBufferDef_t * s = ( struct StreamBufferDef_t * ) xStreamBuffer;

    return s->size - s->count;
}

FAKE_WEAK size_t xStreamBufferNextMessageLengthBytes( StreamBufferHandle_t xStreamBuffer )
{
    struct StreamBufferDef_t * s = ( struct StreamBufferDef_t * ) xStreamBuffer;
    configMESSAGE_BUFFER_LENGTH_TYPE len = 0;

    if( ( s->type == sbTYPE_MESSAGE_BUFFER ) && ( s->count >= HEADER ) )
    {
        get_bytes( s, ( uint8_t * ) &len, HEADER, 0 );
    }
    return len;
}

FAKE_WEAK BaseType_t xStreamBufferIsEmpty( StreamBufferHandle_t xStreamBuffer )
{
    return ( ( struct StreamBufferDef_t * ) xStreamBuffer )->count == 0;
}

FAKE_WEAK BaseType_t xStreamBufferIsFull( StreamBufferHandle_t xStreamBuffer )
{
    struct StreamBufferDef_t * s = ( struct StreamBufferDef_t * ) xStreamBuffer;

    return ( s->type == sbTYPE_MESSAGE_BUFFER ) ? ( s->size - s->count <= HEADER ) : ( s->count == s->size );
}

FAKE_WEAK BaseType_t xStreamBufferReset( StreamBufferHandle_t xStreamBuffer )
{
    struct StreamBufferDef_t * s = ( struct StreamBufferDef_t * ) xStreamBuffer;

    s->head = s->count = 0;
    return pdPASS;
}

FAKE_WEAK BaseType_t xStreamBufferResetFromISR( StreamBufferHandle_t xStreamBuffer )
{
    return xStreamBufferReset( xStreamBuffer );
}

FAKE_WEAK BaseType_t xStreamBufferSetTriggerLevel( StreamBufferHandle_t xStreamBuffer, size_t xTriggerLevel )
{
    struct StreamBufferDef_t * s = ( struct StreamBufferDef_t * ) xStreamBuffer;

    if( xTriggerLevel >= s->size )
    {
        return pdFALSE;
    }
    s->trigger = ( xTriggerLevel == 0 ) ? 1 : xTriggerLevel;
    return pdTRUE;
}

FAKE_WEAK void vStreamBufferDelete( StreamBufferHandle_t xStreamBuffer )
{
    struct StreamBufferDef_t * s = ( struct StreamBufferDef_t * ) xStreamBuffer;

    if( s == NULL )
    {
        return;
    }
    if( s->dyn_buf )
    {
        vPortFree( s->buf );
    }
    if( s->dyn_struct )
    {
        vPortFree( s );
    }
}

FAKE_WEAK uint8_t ucStreamBufferGetStreamBufferType( StreamBufferHandle_t xStreamBuffer )
{
    return ( ( struct StreamBufferDef_t * ) xStreamBuffer )->type;
}

FAKE_WEAK UBaseType_t uxStreamBufferGetStreamBufferNumber( StreamBufferHandle_t xStreamBuffer )
{
    return ( ( struct StreamBufferDef_t * ) xStreamBuffer )->number;
}

FAKE_WEAK void vStreamBufferSetStreamBufferNumber( StreamBufferHandle_t xStreamBuffer, UBaseType_t uxStreamBufferNumber )
{
    ( ( struct StreamBufferDef_t * ) xStreamBuffer )->number = uxStreamBufferNumber;
}

FAKE_WEAK UBaseType_t uxStreamBufferGetStreamBufferNotificationIndex( StreamBufferHandle_t xStreamBuffer )
{
    return ( ( struct StreamBufferDef_t * ) xStreamBuffer )->notify_index;
}

FAKE_WEAK void vStreamBufferSetStreamBufferNotificationIndex( StreamBufferHandle_t xStreamBuffer, UBaseType_t uxNotificationIndex )
{
    ( ( struct StreamBufferDef_t * ) xStreamBuffer )->notify_index = uxNotificationIndex;
}

#endif /* if ( configUSE_STREAM_BUFFERS == 1 ) */
