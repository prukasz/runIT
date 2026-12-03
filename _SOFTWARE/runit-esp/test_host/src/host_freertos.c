/* FreeRTOS on the PC: the kernel is fake-freertos's model (vendor/fake-freertos); this file runs the components'
 * tasks and adds ESP-IDF's ring buffer. A task has a thread of its own (its __thread variables are its own, as on the
 * board), but only one thread ever runs: a task runs when a test lets it (host_freertos.h) and gives the turn back when
 * it waits for something nothing can give it yet. Nothing sleeps and no time passes by itself. */
#include <pthread.h>
#include <stdlib.h>
#include <string.h>
#include "freertos/FreeRTOS.h"
#include "freertos/ringbuf.h"
#include "freertos/semphr.h"
#include "freertos/task.h"
#include "fake_freertos.h"
#include "host_freertos.h"

/* ---- tasks ---------------------------------------------------------------------------------------------------- */

#define HOST_TASKS_MAX 32

typedef struct {
  TaskHandle_t handle;
  TaskFunction_t fn;
  void* arg;
  pthread_t thread;
  pthread_cond_t go;    /* its turn begins */
  pthread_cond_t back;  /* its turn is given back */
  bool started;
  bool ended;           /* its function returned */
  bool turn;            /* it runs, or waits on the tasks it runs */
} host_task_t;

static host_task_t s_tasks[HOST_TASKS_MAX];
static int s_task_count;
static pthread_mutex_t s_lock = PTHREAD_MUTEX_INITIALIZER;  /* hands the turn over; never held while code runs */
static __thread host_task_t* s_self;  /* the task this thread is; NULL: the test */
static unsigned long s_progress;      /* grows each time a wait ends with what it waited for */
static bool s_isr;

static void* task_thread(void* p) {
  host_task_t* t = p;
  s_self = t;
  pthread_mutex_lock(&s_lock);
  while (!t->turn) {
    pthread_cond_wait(&t->go, &s_lock);
  }
  pthread_mutex_unlock(&s_lock);
  t->fn(t->arg);
  pthread_mutex_lock(&s_lock);
  t->ended = true;
  t->turn = false;
  pthread_cond_signal(&t->back);
  pthread_mutex_unlock(&s_lock);
  return NULL;
}

/* fake_task_run's entry for every task, so the task is the current one (notifications, a mutex's holder) for as long
 * as its turn lasts: its thread runs, this one waits until it gives the turn back. */
static void task_entry(void* p) {
  host_task_t* t = p;
  pthread_mutex_lock(&s_lock);
  if (!t->ended) {
    if (!t->started) {
      t->started = true;
      pthread_cond_init(&t->go, NULL);
      pthread_cond_init(&t->back, NULL);
      pthread_create(&t->thread, NULL, task_thread, t);
    }
    t->turn = true;
    pthread_cond_signal(&t->go);
    while (t->turn) {
      pthread_cond_wait(&t->back, &s_lock);
    }
  }
  pthread_mutex_unlock(&s_lock);
}

/* The calling task gives its turn back and waits for its next one. */
static void give_turn_back(host_task_t* t) {
  pthread_mutex_lock(&s_lock);
  t->turn = false;
  pthread_cond_signal(&t->back);
  while (!t->turn) {
    pthread_cond_wait(&t->go, &s_lock);
  }
  pthread_mutex_unlock(&s_lock);
}

TaskHandle_t host_task_create(TaskFunction_t fn, const char* name, void* arg, UBaseType_t prio, StackType_t* stack,
                              StaticTask_t* tcb) {
  if (s_task_count == HOST_TASKS_MAX) {
    abort();  // more tasks than any test needs: raise HOST_TASKS_MAX
  }
  host_task_t* t = &s_tasks[s_task_count++];
  *t = (host_task_t){.fn = fn, .arg = arg};
  t->handle = xTaskCreateStatic(task_entry, name, 1, t, prio, stack, tcb);
  return t->handle;
}

void host_task_run(TaskHandle_t task) {
  for (int i = 0; i < s_task_count; i++) {
    if (s_tasks[i].handle == task && !s_tasks[i].turn) {
      fake_task_run(task);
    }
  }
}

/* Every task that has no turn now gets one; true when one of them got something it waited for. */
static bool run_others(void) {
  const unsigned long before = s_progress;
  for (int i = 0; i < s_task_count; i++) {
    if (!s_tasks[i].turn) {
      fake_task_run(s_tasks[i].handle);
    }
  }
  return s_progress != before;
}

void host_idle(void) {
  while (run_others()) {
  }
}

void host_ms(uint32_t ms) {
  host_idle();
  for (uint32_t i = 0; i < ms; i++) {
    fake_tick_advance(1);
    host_idle();
  }
}

void host_ticks_pass(uint32_t ticks) {
  fake_tick_advance(ticks);
}

void host_tasks_forget(void) {
  s_task_count = 0;
}

/* The scheduler runs, as on the board once app_main is reached: code that checks it (sys_log) sees it running. */
__attribute__((constructor(101))) static void scheduler_started(void) {
  vTaskStartScheduler();
}

BaseType_t xPortInIsrContext(void) {
  return s_isr ? pdTRUE : pdFALSE;
}

void host_isr_set(bool in_isr) {
  s_isr = in_isr;
}

/* ---- waiting -------------------------------------------------------------------------------------------------- */

/* Until `ready` (which takes what it waits for) says so, or `ticks` pass: the other tasks run first. A task that
 * still has nothing gives its turn back and goes on from here at its next one; the test lets time pass a tick at a
 * time, and fails at once on portMAX_DELAY, as nothing else could ever give it. */
static bool wait_until(bool (*ready)(void*), void* ctx, TickType_t ticks) {
  const TickType_t start = xTaskGetTickCount();
  while (true) {
    if (ready(ctx)) {
      s_progress++;
      return true;
    }
    if (ticks == 0 || (ticks != portMAX_DELAY && xTaskGetTickCount() - start >= ticks)) {
      return false;
    }
    if (run_others()) {
      continue;
    }
    if (s_self != NULL) {
      give_turn_back(s_self);
      continue;
    }
    if (ticks == portMAX_DELAY) {
      return false;
    }
    fake_tick_advance(1);
  }
}

typedef struct {
  BaseType_t clear;
  uint32_t value;
} notify_wait_t;

static bool notified(void* p) {
  notify_wait_t* w = p;
  w->value = ulTaskGenericNotifyTake(tskDEFAULT_INDEX_TO_NOTIFY, w->clear, 0);
  return w->value > 0;
}

uint32_t host_notify_take(BaseType_t clear_on_exit, TickType_t ticks) {
  notify_wait_t w = {.clear = clear_on_exit};
  return wait_until(notified, &w, ticks) ? w.value : 0;
}

static bool taken(void* sem) {
  return xQueueSemaphoreTake(sem, 0) == pdTRUE;
}

BaseType_t host_semaphore_take(SemaphoreHandle_t sem, TickType_t ticks) {
  return wait_until(taken, sem, ticks) ? pdTRUE : pdFALSE;
}

static bool tick_reached(void* p) {
  return (TickType_t)(xTaskGetTickCount() - *(const TickType_t*)p) < ((TickType_t)1 << 31);
}

void host_task_delay(TickType_t ticks) {
  TickType_t deadline = xTaskGetTickCount() + (ticks ? ticks : 1);  // a yield waits for the next tick
  (void)wait_until(tick_reached, &deadline, s_self != NULL ? portMAX_DELAY : ticks + 1u);
}

/* ---- ring buffer ---------------------------------------------------------------------------------------------- */

typedef struct rb_item {
  struct rb_item* next;
  size_t size;
  size_t cost;
  bool complete;
  uint8_t data[] __attribute__((aligned(8)));
} rb_item_t;

typedef struct {
  size_t cap;
  size_t used;        /* bytes of the items acquired and not yet returned */
  UBaseType_t items;  /* items in the ring: acquired, or received and not yet returned */
  rb_item_t* head;    /* waiting, oldest first (acquired or complete, not yet received) */
  rb_item_t* tail;
} rb_t;

RingbufHandle_t xRingbufferCreate(size_t size, RingbufferType_t type) {
  return xRingbufferCreateStatic(size, type, NULL, NULL);
}

RingbufHandle_t xRingbufferCreateStatic(size_t size, RingbufferType_t type, uint8_t* storage, StaticRingbuffer_t* st) {
  (void)type, (void)storage, (void)st;
  rb_t* rb = calloc(1, sizeof(*rb));
  rb->cap = size;
  return rb;
}

void vRingbufferDelete(RingbufHandle_t h) {
  rb_t* rb = h;
  if (rb == NULL) {
    return;
  }
  rb_item_t* it = rb->head;
  while (it != NULL) {
    rb_item_t* next = it->next;
    free(it);
    it = next;
  }
  free(rb);
}

void vRingbufferGetInfo(RingbufHandle_t h, UBaseType_t* free_pos, UBaseType_t* read_pos, UBaseType_t* write_pos,
                        UBaseType_t* acq_pos, UBaseType_t* items_waiting) {
  rb_t* rb = h;
  if (free_pos != NULL) *free_pos = 0;
  if (read_pos != NULL) *read_pos = 0;
  if (write_pos != NULL) *write_pos = (UBaseType_t)(rb->used % rb->cap);
  if (acq_pos != NULL) *acq_pos = (UBaseType_t)(rb->used % rb->cap);
  if (items_waiting != NULL) *items_waiting = rb->items;
}

BaseType_t xRingbufferSendAcquire(RingbufHandle_t h, void** item, size_t size, TickType_t ticks) {
  (void)ticks;  // never waits for room: a full ring refuses at once
  rb_t* rb = h;
  const size_t cost = 8 + ((size + 3) & ~(size_t)3);
  if (rb->used + cost > rb->cap) {
    return pdFALSE;
  }
  rb_item_t* it = calloc(1, sizeof(*it) + size);
  it->size = size;
  it->cost = cost;
  rb->used += cost;
  rb->items++;
  if (rb->tail != NULL) {
    rb->tail->next = it;
  } else {
    rb->head = it;
  }
  rb->tail = it;
  *item = it->data;
  return pdTRUE;
}

static rb_item_t* item_of(void* data) {
  return (rb_item_t*)((uint8_t*)data - offsetof(rb_item_t, data));
}

BaseType_t xRingbufferSendComplete(RingbufHandle_t h, void* data) {
  (void)h;
  item_of(data)->complete = true;
  return pdTRUE;
}

BaseType_t xRingbufferSend(RingbufHandle_t h, const void* data, size_t size, TickType_t ticks) {
  void* item = NULL;
  if (xRingbufferSendAcquire(h, &item, size, ticks) != pdTRUE) {
    return pdFALSE;
  }
  memcpy(item, data, size);
  return xRingbufferSendComplete(h, item);
}

BaseType_t xRingbufferSendFromISR(RingbufHandle_t h, const void* data, size_t size, BaseType_t* woken) {
  *woken = pdFALSE;
  return xRingbufferSend(h, data, size, 0);
}

static bool item_waiting(void* h) {
  const rb_t* rb = h;
  return rb->head != NULL && rb->head->complete;
}

void* xRingbufferReceive(RingbufHandle_t h, size_t* size, TickType_t ticks) {
  rb_t* rb = h;
  if (!wait_until(item_waiting, rb, ticks)) {
    return NULL;
  }
  rb_item_t* it = rb->head;
  rb->head = it->next;
  if (rb->head == NULL) {
    rb->tail = NULL;
  }
  *size = it->size;
  return it->data;
}

void vRingbufferReturnItem(RingbufHandle_t h, void* data) {
  rb_t* rb = h;
  rb_item_t* it = item_of(data);
  rb->used -= it->cost;
  if (rb->items > 0) {
    rb->items--;
  }
  free(it);
}
