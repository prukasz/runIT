#pragma once
/* ESP-IDF's semphr.h on the PC (freertos/FreeRTOS.h): the kernel's, with a take that lets the other tasks run first
 * (host_freertos.c). */
#include "freertos/FreeRTOS.h"
#include "freertos/task.h"
#include <semphr.h>

BaseType_t host_semaphore_take(SemaphoreHandle_t sem, TickType_t ticks);
#undef xSemaphoreTake
#define xSemaphoreTake(sem, ticks) host_semaphore_take((sem), (ticks))
