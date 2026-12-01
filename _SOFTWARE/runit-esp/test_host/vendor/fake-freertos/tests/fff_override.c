/* A strong definition (here an fff fake) replaces the weak default from stubs/ while the rest keeps its default. */
#include <stdio.h>
#include <stdlib.h>
#include "FreeRTOS.h"
#include "task.h"
#include "fake_freertos.h"
#include "queue.h"
#include "fff.h"

DEFINE_FFF_GLOBALS;
DECLARE_FAKE_VALUE_FUNC(BaseType_t, xQueueReceive, QueueHandle_t, void *, TickType_t);
DEFINE_FAKE_VALUE_FUNC(BaseType_t, xQueueReceive, QueueHandle_t, void *, TickType_t);
DECLARE_FAKE_VOID_FUNC(vTaskDelay, const TickType_t);
DEFINE_FAKE_VOID_FUNC(vTaskDelay, const TickType_t);

#define CHECK(c) do { if (!(c)) { printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); exit(1); } } while (0)

static BaseType_t deliver_42(QueueHandle_t q, void *buf, TickType_t t)
{
	(void)q; (void)t;
	*(int *)buf = 42;
	return pdTRUE;
}

int main(void)
{
	int v = 0;
	xQueueReceive_fake.custom_fake = deliver_42;
	CHECK(xQueueReceive(NULL, &v, 10) == pdTRUE && v == 42);
	CHECK(xQueueReceive_fake.call_count == 1 && xQueueReceive_fake.arg2_val == 10);
	vTaskDelay(5);
	CHECK(vTaskDelay_fake.call_count == 1 && vTaskDelay_fake.arg0_val == 5);
	CHECK(xTaskGetTickCount() == 0); /* the fake did not advance time; other functions keep their defaults */
	QueueHandle_t q = xQueueCreate(1, 1);
	CHECK(q != NULL);
	puts("fff_override: OK");
	return 0;
}
