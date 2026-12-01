/* Behaviour check of the models in stubs/ (plain asserts, no Unity needed). Run: tools/selftest.sh */
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include "FreeRTOS.h"
#include "task.h"
#include "fake_freertos.h"
#include "queue.h"
#include "semphr.h"
#include "timers.h"
#include "event_groups.h"
#include "message_buffer.h"

#define CHECK(c) do { if (!(c)) { printf("FAIL %s:%d: %s\n", __FILE__, __LINE__, #c); exit(1); } } while (0)

static int ticks_fired;
static void on_timer(TimerHandle_t t) { (void)t; ticks_fired++; }
static int ran;
static void task_fn(void *arg) { ran += *(int *)arg; vTaskDelete(NULL); }

static void test_queue(void)
{
	QueueHandle_t q = xQueueCreate(2, sizeof(int));
	int a = 1, b = 2, c = 3, out = 0;
	CHECK(xQueueSend(q, &a, 0) == pdTRUE);
	CHECK(xQueueSendToFront(q, &b, 0) == pdTRUE);
	CHECK(xQueueSend(q, &c, 0) == pdFALSE);
	CHECK(uxQueueMessagesWaiting(q) == 2 && uxQueueSpacesAvailable(q) == 0);
	CHECK(xQueuePeek(q, &out, 0) == pdTRUE && out == 2);
	CHECK(xQueueReceive(q, &out, 0) == pdTRUE && out == 2);
	CHECK(xQueueReceive(q, &out, 0) == pdTRUE && out == 1);
	TickType_t t0 = xTaskGetTickCount();
	CHECK(xQueueReceive(q, &out, 50) == pdFALSE);
	CHECK(xTaskGetTickCount() - t0 == 50);
	CHECK(xQueueReceive(q, &out, portMAX_DELAY) == pdFALSE);
	vQueueDelete(q);
}
static void test_semaphores(void)
{
	SemaphoreHandle_t bin = xSemaphoreCreateBinary(), mtx = xSemaphoreCreateMutex(), cnt = xSemaphoreCreateCounting(3, 1);
	CHECK(xSemaphoreTake(bin, 0) == pdFALSE);
	CHECK(xSemaphoreGive(bin) == pdTRUE && xSemaphoreGive(bin) == pdFALSE);
	CHECK(xSemaphoreTake(bin, 0) == pdTRUE);
	CHECK(xSemaphoreTake(mtx, 0) == pdTRUE && xSemaphoreTake(mtx, 0) == pdFALSE);
	CHECK(xSemaphoreGetMutexHolder(mtx) == xTaskGetCurrentTaskHandle());
	CHECK(xSemaphoreGive(mtx) == pdTRUE && xSemaphoreGive(mtx) == pdFALSE);
	CHECK(uxSemaphoreGetCount(cnt) == 1);
	xSemaphoreGive(cnt); xSemaphoreGive(cnt);
	CHECK(xSemaphoreGive(cnt) == pdFALSE && uxSemaphoreGetCount(cnt) == 3);
	SemaphoreHandle_t rm = xSemaphoreCreateRecursiveMutex();
	CHECK(xSemaphoreTakeRecursive(rm, 0) && xSemaphoreTakeRecursive(rm, 0));
	CHECK(xSemaphoreGiveRecursive(rm) && xSemaphoreGetMutexHolder(rm) != NULL);
	CHECK(xSemaphoreGiveRecursive(rm) && xSemaphoreGetMutexHolder(rm) == NULL);
}
static void test_tasks_and_notify(void)
{
	int one = 1;
	TaskHandle_t h = NULL;
	CHECK(xTaskCreate(task_fn, "worker", 256, &one, 3, &h) == pdPASS && h != NULL);
	CHECK(ran == 0 && uxTaskGetNumberOfTasks() == 1 && uxTaskPriorityGet(h) == 3);
	CHECK(strcmp(pcTaskGetName(h), "worker") == 0 && xTaskGetHandle("worker") == h);
	fake_task_run(h);
	CHECK(ran == 1 && uxTaskGetNumberOfTasks() == 0);
	CHECK(ulTaskNotifyTake(pdTRUE, 0) == 0);
	xTaskNotifyGive(NULL); xTaskNotifyGive(NULL);
	CHECK(ulTaskNotifyTake(pdFALSE, 0) == 2 && ulTaskNotifyTake(pdTRUE, 0) == 1 && ulTaskNotifyTake(pdTRUE, 0) == 0);
	uint32_t v = 0;
	CHECK(xTaskNotifyWait(0, 0xFF, &v, 0) == pdFALSE);
	xTaskNotify(NULL, 0x5, eSetBits);
	CHECK(xTaskNotifyWait(0, 0xFF, &v, 0) == pdTRUE && v == 0x5);
	CHECK(fake_scheduler_started() == 0);
	vTaskStartScheduler();
	CHECK(fake_scheduler_started() == 1);
	TickType_t last = xTaskGetTickCount();
	vTaskDelayUntil(&last, 10);
	CHECK(xTaskGetTickCount() == 10 && last == 10);
}
static void test_timers_and_events(void)
{
	TimerHandle_t once = xTimerCreate("once", 10, pdFALSE, NULL, on_timer);
	TimerHandle_t rep = xTimerCreate("rep", 4, pdTRUE, NULL, on_timer);
	ticks_fired = 0;
	fake_tick_advance(100);
	CHECK(ticks_fired == 0);
	CHECK(xTimerStart(once, 0) && xTimerStart(rep, 0) && xTimerIsTimerActive(once));
	fake_tick_advance(10);
	CHECK(ticks_fired == 1 + 2 && !xTimerIsTimerActive(once) && xTimerIsTimerActive(rep)); /* once + rep at +4, +8 */
	xTimerStop(rep, 0);
	fake_tick_advance(100);
	CHECK(ticks_fired == 3);
	xTimerDelete(once, 0); xTimerDelete(rep, 0);

	EventGroupHandle_t g = xEventGroupCreate();
	xEventGroupSetBits(g, 0x3);
	CHECK(xEventGroupWaitBits(g, 0x1, pdTRUE, pdTRUE, 0) == 0x3 && xEventGroupGetBits(g) == 0x2);
	CHECK((xEventGroupWaitBits(g, 0x6, pdFALSE, pdTRUE, 5) & 0x6) != 0x6);
	vEventGroupDelete(g);
}
static void test_buffers_and_heap(void)
{
	StreamBufferHandle_t s = xStreamBufferCreate(8, 1);
	char out[16];
	CHECK(xStreamBufferSend(s, "0123456789", 10, 0) == 8 && xStreamBufferIsFull(s));
	CHECK(xStreamBufferReceive(s, out, 3, 0) == 3 && memcmp(out, "012", 3) == 0);
	vStreamBufferDelete(s);
	MessageBufferHandle_t m = xMessageBufferCreate(32);
	CHECK(xMessageBufferSend(m, "ab", 2, 0) == 2 && xMessageBufferSend(m, "cde", 3, 0) == 3);
	CHECK(xMessageBufferNextLengthBytes(m) == 2);
	CHECK(xMessageBufferReceive(m, out, 1, 0) == 0);
	CHECK(xMessageBufferReceive(m, out, 16, 0) == 2 && xMessageBufferReceive(m, out, 16, 0) == 3);
	vMessageBufferDelete(m);

	size_t free0 = xPortGetFreeHeapSize();
	void *p = pvPortMalloc(100);
	CHECK(p != NULL && xPortGetFreeHeapSize() < free0);
	vPortFree(p);
	CHECK(xPortGetFreeHeapSize() == free0);
	fake_heap_fail_after(0);
	CHECK(xQueueCreate(1, 1) == NULL);
	CHECK(xQueueCreate(1, 1) != NULL);
}
static void test_real_api_surface(void)
{
	/* indexed notifications are separate slots */
	uint32_t v = 0;
	xTaskNotifyIndexed(NULL, 1, 0x10, eSetBits);
	CHECK(xTaskNotifyWaitIndexed(0, 0, 0, &v, 0) == pdFALSE);
	CHECK(xTaskNotifyWaitIndexed(1, 0, 0xFFFFFFFF, &v, 0) == pdTRUE && v == 0x10);
	CHECK(ulTaskNotifyValueClear(NULL, 0xFF) == 0);

	/* queue set reports which member has data */
	QueueHandle_t a = xQueueCreate(2, sizeof(int)), b = xQueueCreate(2, sizeof(int));
	QueueSetHandle_t set = xQueueCreateSet(4);
	int x = 7;
	CHECK(xQueueAddToSet(a, set) == pdPASS && xQueueAddToSet(b, set) == pdPASS);
	CHECK(xQueueSelectFromSet(set, 0) == NULL);
	xQueueSend(b, &x, 0);
	CHECK(xQueueSelectFromSet(set, 0) == b);

	/* static allocation uses the caller's storage and no heap */
	static StaticQueue_t sq; static uint8_t sbuf[4 * sizeof(int)];
	static StaticSemaphore_t ssem; static StaticTimer_t stmr; static StaticEventGroup_t seg;
	size_t free0 = xPortGetFreeHeapSize();
	QueueHandle_t q = xQueueCreateStatic(4, sizeof(int), sbuf, &sq);
	SemaphoreHandle_t m = xSemaphoreCreateMutexStatic(&ssem);
	TimerHandle_t t = xTimerCreateStatic("s", 5, pdFALSE, NULL, on_timer, &stmr);
	EventGroupHandle_t g = xEventGroupCreateStatic(&seg);
	CHECK(q && m && t && g && xPortGetFreeHeapSize() == free0);
	CHECK(xSemaphoreTake(m, 0) == pdTRUE);

	/* timer commands from ISR use the *_FROM_ISR command ids */
	BaseType_t woken = 1;
	ticks_fired = 0;
	CHECK(xTimerStartFromISR(t, &woken) == pdPASS && woken == pdFALSE);
	fake_tick_advance(5);
	CHECK(ticks_fired == 1);
	CHECK(xTimerChangePeriod(t, 2, 0) == pdPASS && xTimerGetPeriod(t) == 2 && xTimerIsTimerActive(t));
	CHECK(xTimerChangePeriod(t, 0, 0) == pdFAIL);

	/* timeout helper */
	TimeOut_t to; TickType_t left = 10;
	vTaskSetTimeOutState(&to);
	fake_tick_advance(4);
	CHECK(xTaskCheckForTimeOut(&to, &left) == pdFALSE && left == 6);
	fake_tick_advance(6);
	CHECK(xTaskCheckForTimeOut(&to, &left) == pdTRUE && left == 0);

	/* allocation failure reaches the kernel objects */
	fake_heap_fail_after(0);
	CHECK(xTaskCreate(task_fn, "x", 128, NULL, 1, NULL) == errCOULD_NOT_ALLOCATE_REQUIRED_MEMORY);
	CHECK(xEventGroupCreate() != NULL);
	vTaskStartScheduler();
	CHECK(xTaskGetSchedulerState() == taskSCHEDULER_RUNNING);
}

int main(void)
{
	void (*tests[])(void) = {test_queue, test_semaphores, test_tasks_and_notify, test_timers_and_events,
				 test_buffers_and_heap, test_real_api_surface};
	for (size_t i = 0; i < sizeof(tests) / sizeof(tests[0]); i++) {
		fake_freertos_reset();
		tests[i]();
	}
	puts("selftest: OK");
	return 0;
}
