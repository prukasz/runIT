# Host tests

Unit tests of the firmware's components built with `gcc` on the PC, with [Unity](vendor/unity/) (the same Unity ESP-IDF ships, so a test can later also run on the board or in QEMU). The component's code is the real one; only the platform it stands on is replaced.

```
python test_host/run.py                 # every component with host/host_test.json (from runit-esp/)
python test_host/run.py errors          # one
python test_host/run.py errors -k wire  # only the test files whose path contains "wire"
python test_host/run.py --list
```

Needs `gcc` (any, 32- or 64-bit) and Python. Output goes to `runit-esp/build_host/` (not committed). Exit code 1 when any test fails. The repo's pre-push hook (`tools/git-hooks/pre-push`) runs them all before a push that changes `runit-esp/components/` or `test_host/`. While changing tests, run one component at a time.

The components are found in `runit-esp/components/` (any depth) by their folder name, which is unique (two of one name stop the runner).

## What is in here

| Path | Role |
|---|---|
| `run.py` | Finds the components, builds each test file with its sources into one executable per variant, runs it |
| `vendor/unity/` | Unity 2.6 (MIT), copied from ESP-IDF; not edited |
| `vendor/fake-freertos/` | fake-freertos: the real, unmodified headers of the FreeRTOS kernel (`freertos/`, its version in `freertos/VENDORED`) and a model of the kernel behind them (`stubs/`: tasks, queues, semaphores and mutexes, notifications, software timers, event groups, stream buffers, the heap; nothing runs by itself, a tick moves when told to); its `README.md`. Not edited |
| `include/` | Stand-ins for what a component gets from ESP-IDF and the lower layers: `FreeRTOSConfig.h` (fake-freertos's default with ESP-IDF's priorities), `freertos/FreeRTOS.h`, `task.h`, `semphr.h` (the kernel's, with ESP-IDF's port: the critical section with its lock `portMUX_TYPE` / `portENTER_CRITICAL(&m)` / `taskENTER_CRITICAL(&m)` (one thread runs: nothing to exclude), `xPortInIsrContext`; and a semaphore take or notification wait that lets the other tasks run first), `freertos/ringbuf.h` (ESP-IDF's ring buffer: `SendAcquire` / `Complete`, `Send`, `SendFromISR`, `Receive`, `ReturnItem`, with a no-split ring's byte accounting), `host_freertos.h` (the test's side: below), `esp_err.h` (`ESP_OK`, `ESP_FAIL`, `ESP_ERR_NO_MEM`, `_INVALID_ARG`, `_INVALID_STATE` with ESP-IDF's values), `esp_log.h` (a spy: `host_log_*` read what was logged; `ESP_LOGE` .. `ESP_LOGD`, `ESP_EARLY_LOGE`; `host_log_echo` prints every line to stderr too), `utils.h` (`ARRAY_LEN`, `MUST_USE`, `NO_WAIT`, `MSEC`, `u_ringbuf_clear`, the mutex guards and the `U_*_DEFINE` / `U_TASK_START` macros, a task made the host's way), `board_time.h` (`board_time_now_ms`, `_uptime_ms` and `_at_uptime_ms`: one clock the test sets with `host_time_set`), `host_mocks.h`, `host_assert.h` (`TEST_ASSERT_ERR_TAG(tag, e)`: an error chain is there and has this outermost tag; a missing one is a clean FAIL), `esp_heap_caps.h` (the C heap; `host_heap_limit` makes a larger allocation fail), `esp_timer.h` (`esp_timer_get_time` is the tick in microseconds, a timer is a FreeRTOS software timer: it fires as `host_ms` passes), `nvs.h` (the blobs of the default partition in memory; `host_nvs_clear` erases them), `esp_compiler.h` (`likely`, `unlikely`, `__packed`, `__always_inline`), `esp_random.h` (`esp_random` gives the word the test set with `host_random_set`, 0 until set), `freertos/queue.h` and `freertos/timers.h` (the kernel's) |
| `src/` | Their code, all of it built into every suite: `host_mocks.c` (the clock, the log spy, the random word), `host_freertos.c` (the tasks' turns, the waits, the ring buffer), `host_platform.c` (the heap, esp_timer, NVS) |

## Tasks and time

Nothing runs by itself and no time passes by itself (`host_freertos.h`):

| Call | What happens |
|---|---|
| `host_idle()` | The components' tasks run until none of them has anything to do: each runs until it waits for something nothing can give it yet |
| `host_ms(ms)` | Time passes a tick (a millisecond) at a time, the tasks running after each: board timers come due at their tick |
| `host_task_run(task)` | One task, until it waits |
| `host_ticks_pass(ticks)` | Time passes and nothing else runs: a callback that takes long |
| `host_isr_set(true)` | The test acts as an ISR until it says otherwise |

A task is a component's `U_TASK_START`, with a thread of its own (its `__thread` variables are its own, as on the board), but only one thread ever runs: a task's turn ends when it waits, and its next turn goes on from that wait. A task's `vTaskDelay` is a wait for its tick: its turn ends, and it goes on once the test has let that much time pass. A wait in the test itself (a semaphore, a notification, a ring buffer, `vTaskDelay`) runs the tasks first, then lets time pass up to its timeout; `portMAX_DELAY` with nothing left to run fails at once. The scheduler is started before the first constructor, as on the board by the time a component runs.

## Adding tests to a component

Create `components/<group>/<name>/host/`:

1. `host_test.json`:
   ```json
   {
     "sources": ["foo.c", "foo_util.c"],
     "tests": ["host/test_foo.c"],
     "config": "host/foo_host_config.h",
     "deps": ["errors"],
     "variants": {"default": [], "small": ["-DCONFIG_FOO_SIZE=4"]}
   }
   ```
   `sources`, `tests` and `includes` (optional: more include folders, when the component's `INCLUDE_DIRS` has more than `"."`, e.g. `["errors"]`; `"core/*"` is every folder in `core/`) are relative to the component folder. `deps` are other components with a `host_test.json`: their sources and config are built in and their folder is on the include path (a component needs the dependencies its code includes). `variants` (optional) are extra compiler flags; the tests run once per variant.
2. `foo_host_config.h`: the component's `CONFIG_*` defaults from its Kconfig, each `#ifndef`-guarded so a variant can override it. `run.py` makes an `sdkconfig.h` that includes the config of the component and its deps.
3. `test_foo.c`: Unity, with its own `main()`:
   ```c
   #include "unity.h"
   #include "foo.h"
   void setUp(void) {}
   void tearDown(void) {}
   static void test_something(void) { TEST_ASSERT_EQUAL_INT(3, foo_add(1, 2)); }
   int main(void) { UNITY_BEGIN(); RUN_TEST(test_something); return UNITY_END(); }
   ```

Rules:
- Test state and results (bytes, return values, what the log spy caught), not calls. Use the real code of the component and of its deps; replace only what the PC does not have (FreeRTOS, drivers, the clock).
- A host test is a unit test: it never sleeps, never waits on another thread and never depends on the PC's clock. It publishes, sends or starts, then calls `host_idle()` (or `host_ms(n)` for what happens at a tick) and checks the state; "nothing more happened" is the state after `host_idle()`. A task of the test's own (a call that holds a device's lock while the test goes on) is a `U_TASK_START` the test runs with `host_task_run`. Priorities, stacks and an interrupt's timing are not modelled.
- A stand-in grows only when a component needs it: add it to `include/` and `src/` (shared by all), in the smallest form that compiles and lets a test observe or control the thing (a stub with a setter, a spy with a reader). Hardware-specific behaviour (an ISR's timing, a spinlock between cores, real concurrency) is not tested here.
- The host has 8-byte pointers: a test never relies on the size of a struct with pointers. An error node's header is larger here than on the board, so a component with an error payload over 12 B builds with a larger pool block (`-DCONFIG_ERRORS_POOL_BLOCK_SIZE=40` in its variant, as `sys_device`).
- A test that fails mid-way is left by Unity's jump: what it set up for the component (a hold of events, a task waiting for the test, a hook that waits) lives where `tearDown` can end it (static, not on the test's stack).
- A change to a component's behaviour comes with its test, in the same commit: the repo's pre-commit hook (`tools/check_change.py`) stops a commit with a component's code and nothing from its `host/`, until a test is staged or `python tools/check_change.py --ack` says none is needed.
- Examples: `components/core/errors/host/` (no tasks), `components/sys/sys_event/host/` (a component's tasks), `components/core/timer/host/` (time), `components/sys/sys_device/host/` (a task of the test's own).
