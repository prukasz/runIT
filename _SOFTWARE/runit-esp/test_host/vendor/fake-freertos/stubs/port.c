#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "FreeRTOS.h"
#include "fake_freertos.h"

/* Heap model: malloc underneath, accounting against configTOTAL_HEAP_SIZE (see fake_freertos.h). */

#define OVERHEAD    16U

union header
{
    size_t size;
    max_align_t align;
};

static size_t limit = configTOTAL_HEAP_SIZE;
static size_t used;
static size_t min_free = configTOTAL_HEAP_SIZE;
static size_t n_allocs;
static size_t n_frees;
static int fail_after = -1;

void fake_heap_reset( void )
{
    limit = configTOTAL_HEAP_SIZE;
    used = 0;
    min_free = configTOTAL_HEAP_SIZE;
    n_allocs = n_frees = 0;
    fail_after = -1;
}

void fake_heap_set_limit( size_t xBytes )
{
    limit = xBytes;
    if( xBytes < min_free )
    {
        min_free = xBytes;
    }
}

void fake_heap_fail_after( int lAllocations )
{
    fail_after = lAllocations;
}

FAKE_WEAK void fake_freertos_assert_failed( const char * expr, const char * file, int line )
{
    fprintf( stderr, "configASSERT failed: %s (%s:%d)\n", expr, file, line );
    abort();
}

FAKE_WEAK void vApplicationMallocFailedHook( void )
{
}


FAKE_WEAK void * pvPortMalloc( size_t xWantedSize )
{
    void * ret = NULL;

    if( xWantedSize != 0 )
    {
        size_t acct = ( ( xWantedSize + 7U ) & ~( size_t ) 7U ) + OVERHEAD;
        int inject = ( fail_after == 0 );

        if( fail_after > 0 )
        {
            fail_after--;
        }
        else if( inject )
        {
            fail_after = -1;
        }

        if( !inject && acct <= limit && used <= limit - acct )
        {
            union header * h = malloc( sizeof( *h ) + xWantedSize );

            if( h != NULL )
            {
                h->size = acct;
                used += acct;
                n_allocs++;
                if( limit - used < min_free )
                {
                    min_free = limit - used;
                }
                ret = h + 1;
            }
        }
    }

    #if ( configUSE_MALLOC_FAILED_HOOK == 1 )
        if( ret == NULL )
        {
            vApplicationMallocFailedHook();
        }
    #endif
    return ret;
}

FAKE_WEAK void * pvPortCalloc( size_t uxNum, size_t uxSize )
{
    void * p = ( uxSize != 0 && uxNum > ( ( size_t ) -1 ) / uxSize ) ? NULL : pvPortMalloc( uxNum * uxSize );

    if( p != NULL )
    {
        memset( p, 0, uxNum * uxSize );
    }
    return p;
}

FAKE_WEAK void vPortFree( void * pv )
{
    if( pv != NULL )
    {
        union header * h = ( union header * ) pv - 1;
        used -= ( h->size < used ) ? h->size : used;
        n_frees++;
        free( h );
    }
}

FAKE_WEAK size_t xPortGetFreeHeapSize( void )
{
    return used > limit ? 0 : limit - used;
}

FAKE_WEAK size_t xPortGetMinimumEverFreeHeapSize( void )
{
    return min_free;
}

FAKE_WEAK void xPortResetHeapMinimumEverFreeHeapSize( void )
{
    min_free = xPortGetFreeHeapSize();
}

FAKE_WEAK void vPortHeapResetState( void )
{
    fake_heap_reset();
}

FAKE_WEAK void vPortInitialiseBlocks( void )
{
}

FAKE_WEAK void vPortDefineHeapRegions( const HeapRegion_t * const pxHeapRegions )
{
    ( void ) pxHeapRegions;
}

FAKE_WEAK void vPortGetHeapStats( HeapStats_t * pxHeapStats )
{
    size_t free_now = xPortGetFreeHeapSize();

    pxHeapStats->xAvailableHeapSpaceInBytes = free_now;
    pxHeapStats->xSizeOfLargestFreeBlockInBytes = free_now;
    pxHeapStats->xSizeOfSmallestFreeBlockInBytes = free_now;
    pxHeapStats->xNumberOfFreeBlocks = free_now != 0;
    pxHeapStats->xMinimumEverFreeBytesRemaining = min_free;
    pxHeapStats->xNumberOfSuccessfulAllocations = n_allocs;
    pxHeapStats->xNumberOfSuccessfulFrees = n_frees;
}
