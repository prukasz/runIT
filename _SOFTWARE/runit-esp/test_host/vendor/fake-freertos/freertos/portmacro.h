/*
 * Host port for fake-freertos (not part of the FreeRTOS kernel; the other headers in this directory are). Modeled on the
 * Posix/Linux port's portmacro.h, but there is no scheduler and no context switch: critical sections, interrupt
 * masking and yields do nothing. Tasks never run by themselves (see stubs/tasks.c).
 */
#ifndef PORTMACRO_H
#define PORTMACRO_H

#include <limits.h>
#include <stdint.h>

#define portCHAR                 char
#define portFLOAT                float
#define portDOUBLE               double
#define portLONG                 long
#define portSHORT                short
#define portSTACK_TYPE           unsigned long
#define portBASE_TYPE            long
#define portPOINTER_SIZE_TYPE    intptr_t

typedef portSTACK_TYPE   StackType_t;
typedef long             BaseType_t;
typedef unsigned long    UBaseType_t;
typedef uint32_t         TickType_t;

#define portMAX_DELAY              ( ( TickType_t ) 0xffffffffUL )
#define portTICK_TYPE_IS_ATOMIC    1

#define portSTACK_GROWTH                   ( -1 )
#define portHAS_STACK_OVERFLOW_CHECKING    ( 0 )
#define portTICK_PERIOD_MS                 ( ( TickType_t ) 1000 / configTICK_RATE_HZ )
#define portBYTE_ALIGNMENT                 8

#define portYIELD()                              ( ( void ) 0 )
#define portEND_SWITCHING_ISR( x )               ( ( void ) ( x ) )
#define portYIELD_FROM_ISR( x )                  ( ( void ) ( x ) )
#define portSET_INTERRUPT_MASK_FROM_ISR()        ( ( UBaseType_t ) 0 )
#define portCLEAR_INTERRUPT_MASK_FROM_ISR( x )   ( ( void ) ( x ) )
#define portDISABLE_INTERRUPTS()                 ( ( void ) 0 )
#define portENABLE_INTERRUPTS()                  ( ( void ) 0 )
#define portENTER_CRITICAL()                     ( ( void ) 0 )
#define portEXIT_CRITICAL()                      ( ( void ) 0 )

#define portTASK_FUNCTION_PROTO( vFunction, pvParameters )   void vFunction( void * pvParameters )
#define portTASK_FUNCTION( vFunction, pvParameters )         void vFunction( void * pvParameters )

#define portMEMORY_BARRIER()    __asm volatile ( "" ::: "memory" )

/* Weak-symbol marker used by the default implementations in stubs/ (an fff fake or a test's own definition wins). */
#define FAKE_WEAK    __attribute__( ( weak ) )

#endif /* PORTMACRO_H */
