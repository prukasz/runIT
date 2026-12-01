# fake-freertos

Host-native unit testing of application code written for FreeRTOS: no cross compiler, no board, no scheduler. The
public headers are the **real, unmodified FreeRTOS kernel headers (V11.3.3)**; what is faked is the kernel behind
them (`stubs/`), as small models you can reason about. Consumed as a git submodule by firmware projects that unit-test
plain C logic (state machines, parsers, producers and consumers of queues) on the host and in CI. It is the FreeRTOS
sibling of `fake-zephyr`, and the two follow the same ideas.

## Related docs

None yet; this README is the only doc. Add per-subsystem notes here as coverage grows and link them from this list.

## Why this exists

FreeRTOS code is normally testable two ways: on real hardware, or in a simulator port (the POSIX/Linux or Windows
port), which runs the real kernel with real threads. Both are the right tool for integration testing and both make a unit
test slow and timing-dependent ("does `process_cmd()` return `-EBUSY` when the queue is full?" should not depend on
thread scheduling).

`fake-freertos` compiles your file against the real kernel headers and links it with small stand-in implementations of the
kernel functions, so a test is a plain native executable that runs in milliseconds and is deterministic.

### Design decisions

- **Real headers, fake kernel.** `freertos/*.h` are copied unmodified from the FreeRTOS-Kernel repository by
  `tools/vendor.sh`, together with the version, commit and a checksum of every file (`freertos/VENDORED`). The first
  version of this repo had hand-written headers; they drifted from the real API (the 11.x kernel split
  `xTimerGenericCommand` into `...FromTask`/`...FromISR`, added indexed notifications, and so on) and had to be corrected
  by hand. With the real headers the **compiler checks every stub against the real prototype**, and your code sees exactly
  the macros and types it will see on the target (`xQueueSend` is the real macro for `xQueueGenericSend`, `portMAX_DELAY`
  is the real constant, and so on). The headers also hide APIs behind your `FreeRTOSConfig.h` switches, as on the target.
- **Own files are few and separate:** `freertos/portmacro.h` (a host "port" with no-op critical sections), `fake_freertos.h`
  (test helpers), `fff.h` (vendored [fff](https://github.com/meekrosoft/fff)), and `config/FreeRTOSConfig.h` (a default
  configuration, kept in its own directory so that your project's `FreeRTOSConfig.h` can win; see "Using this repo").
- **Deterministic time instead of a scheduler.** Nothing runs by itself. The tick counter moves only when the test calls
  `fake_tick_advance(n)` or when code calls something that waits, and software timers fire from that. A task is a function
  the test calls (`fake_task_run`). Running tasks on host threads was rejected: it brings back the nondeterminism a unit
  test should avoid.
- **A call that would block returns as if its timeout elapsed.** `xQueueReceive(q, &x, 100)` on an empty queue returns
  `pdFALSE` and advances the tick by 100 (so timers fire meanwhile). With `portMAX_DELAY` it returns at once instead of
  hanging the test, because no other task exists that could wake it. For "another task delivers the item", use an fff
  `custom_fake` or put the item in the queue before the call.
- **Weak defaults next to fff.** Stubs are `__attribute__((weak))`. A test that defines the same symbol, for example with
  fff's `DEFINE_FAKE_VALUE_FUNC`, replaces the model for that one function and keeps the rest (GNU/ELF rule; gcc/clang on
  Linux).
- **The stubs are compiled with your configuration**, so they are written to build under any configuration the kernel
  accepts; `tools/check.sh` builds them with the default and with a minimal one (`tests/config_min`).
- **One mainline branch, consumers pin a commit.** Hand-written stubs, not generated; not a FreeRTOS module.

## Current coverage

193 functions are declared by the real headers in the default configuration: 160 are implemented, 33 are skipped on
purpose and listed with a reason in `tools/api-skip.txt` (port layer, kernel internals, co-routines, priority inheritance,
the intrusive list). `tools/api-coverage.py` fails when a public function is neither.

| Area | Real headers | Model |
|---|---|---|
| Tasks | `task.h` | Handles, names, priorities, state, `vTaskDelete`, delays (advance the tick), suspend/resume, scheduler flag (`vTaskStartScheduler` returns), time-out helpers, task tags, thread-local pointers, `uxTaskGetSystemState`. **Notifications**: per task and per index (`configTASK_NOTIFICATION_ARRAY_ENTRIES`). `fake_task_run(h)` calls the entry function once |
| Queues | `queue.h` | **Functional FIFO** of copied items (back/front/overwrite, peek, counts, ISR variants), **queue sets** (a set receives the handle of each member that gets data), static creation on your buffers |
| Semaphores, mutexes | `semphr.h` | Binary, counting, mutex (created available), recursive mutex, on top of the queue model; the holder is the current task. Priority inheritance is not modelled |
| Software timers | `timers.h` | Commands (start/stop/reset/change period/delete, and their `FromISR` forms) act at once; callbacks run from `fake_tick_advance`; periodic re-arm, one-shot goes dormant; `xTimerPendFunctionCall` calls at once |
| Event groups | `event_groups.h` | Functional set/clear/wait/sync, 24 usable bits (32-bit tick) |
| Stream, message, batching buffers | `stream_buffer.h`, `message_buffer.h` | Functional FIFO; message buffers keep boundaries with a `size_t` header; send/receive-completed callbacks are called |
| Heap | `portable.h` | `pvPortMalloc` & co. with free-heap accounting against `configTOTAL_HEAP_SIZE`; every dynamic kernel object draws from it; `vApplicationMallocFailedHook` is called when `configUSE_MALLOC_FAILED_HOOK` is 1 |
| fff | `fff.h` | Vendored [fff](https://github.com/meekrosoft/fff) |

**Models, not the kernel.** A passing test proves the logic against the model. Scheduling order, priorities, preemption,
stack use, interrupt timing and real blocking must be checked on the target. Not modelled: priority inheritance, tickless
idle, run-time statistics, MPU, SMP/core affinity, co-routines. `configASSERT` in your own config runs as you defined it;
the default config calls `fake_freertos_assert_failed()`, a weak function that prints and aborts, so a test can define it
and `longjmp` to check an assert.

### Worked example

Code under test (`app/led_ctl.c`) reads commands from a queue and blinks with a timer:

```c
/* app/led_ctl.c */
#include "FreeRTOS.h"
#include "queue.h"
#include "timers.h"
extern void led_set(int on);
static TimerHandle_t blink;
static void blink_cb(TimerHandle_t t) { (void)t; static int s; led_set(s ^= 1); }

void led_ctl_init(void) { blink = xTimerCreate("blink", pdMS_TO_TICKS(500), pdTRUE, NULL, blink_cb); }
int  led_ctl_poll(QueueHandle_t cmds)
{
	char c;
	if (xQueueReceive(cmds, &c, 0) != pdTRUE) return -1;
	if (c == 'B') xTimerStart(blink, 0); else xTimerStop(blink, 0);
	return 0;
}
```

The test (Unity shown; plain asserts work too):

```c
#include "unity.h"
#include "FreeRTOS.h"
#include "task.h"
#include "queue.h"
#include "fake_freertos.h"
#include "fff.h"
DEFINE_FFF_GLOBALS;
DECLARE_FAKE_VOID_FUNC(led_set, int);
DEFINE_FAKE_VOID_FUNC(led_set, int);

void setUp(void) { fake_freertos_reset(); RESET_FAKE(led_set); led_ctl_init(); }

void test_blink_command_toggles_led_every_500_ms(void)
{
	QueueHandle_t q = xQueueCreate(4, sizeof(char));
	xQueueSend(q, &(char){'B'}, 0);
	TEST_ASSERT_EQUAL(0, led_ctl_poll(q));
	fake_tick_advance(pdMS_TO_TICKS(1000));      /* two periods pass, two callbacks run */
	TEST_ASSERT_EQUAL(2, led_set_fake.call_count);
}
```

## Using this repo

Add it as a submodule. Two include directories are needed: the kernel headers, and the directory with your
`FreeRTOSConfig.h`. Put your configuration first; use this repo's `config/` only when the project has none (the real
`FreeRTOS.h` includes `"FreeRTOSConfig.h"`, so the first match on the include path wins).

```sh
git submodule add <url-of-this-repo> tests/fake-freertos
cc -I app/config -I tests/fake-freertos/freertos -I tests/vendor/unity \
   your_test.c your_app_file.c tests/fake-freertos/stubs/*.c tests/vendor/unity/unity.c \
   -o build/your_test && ./build/your_test
# no FreeRTOSConfig.h of its own: replace "-I app/config" with "-I tests/fake-freertos/config"
```

`stubs/*.c` is a fine default (unused weak functions cost nothing); the stubs are compiled with your configuration.
Include `FreeRTOS.h` before the other kernel headers, as the kernel requires, then `fake_freertos.h` for the helpers.

Helpers that are not in FreeRTOS (all `fake_`): `fake_freertos_reset()` (call it in `setUp`), `fake_tick_advance(n)`,
`fake_task_run(h)`, `fake_scheduler_started()`, `fake_task_count_created()`, `fake_heap_set_limit(bytes)`,
`fake_heap_fail_after(n)`, `fake_heap_reset()`.

## Maintaining this repo

```sh
tools/vendor.sh [V11.3.3]   # copy the kernel headers unchanged from a tag (default: the latest release)
tools/check.sh              # vendored files untouched, every header and stub compiles, API coverage
tools/selftest.sh           # behaviour of the models; an fff fake overriding a weak default
```

To move to a newer kernel: run `tools/vendor.sh`, then `tools/check.sh`. A changed prototype shows up as a compile error in
a stub, a new public function as `MISSING` in the coverage report: implement it, or list it in `tools/api-skip.txt`
with a reason. The stubs target the 11.3 series; an older kernel (tried: V10.6.2) fails to compile them on purpose.

Licenses: this repo MIT (`LICENSE`); the vendored headers are the FreeRTOS kernel's MIT license (`LICENSE-FreeRTOS.md`).

## Documentation standard for this repo's own docs

Every doc page is written for a developer who has never seen this repo: explain the architecture and the reasoning, not
only the pieces; include a worked example for every non-trivial piece; list related docs up front; be detailed and
approachable, spelling out acronyms on first use.
