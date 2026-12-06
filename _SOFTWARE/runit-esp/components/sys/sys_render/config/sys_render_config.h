/**
 * @file
 * @brief Limits of the render: constants
 */
#pragma once
#include <stdint.h>
#ifdef ESP_PLATFORM
#include "sdkconfig.h"
#endif

/** @brief The slowest refresh rate install takes (Hz) */
#define SYS_RENDER_REFRESH_HZ_MIN 1u
/** @brief The fastest refresh rate install takes (Hz) */
#define SYS_RENDER_REFRESH_HZ_MAX 60u

/** @brief The smallest pool install takes (B) */
#define SYS_RENDER_HEAP_BYTES_MIN 32768u
/** @brief The largest pool install takes (B) */
#define SYS_RENDER_HEAP_BYTES_MAX 204800u

/** @brief What sys_render_pool_check keeps free for what the engine allocates by itself (B) */
#define SYS_RENDER_POOL_RESERVE_BYTES 2048u

/** @brief The longest wait for the end of a FLUSH (ms) */
#define SYS_RENDER_FLUSH_TIMEOUT_MS 200u

/** @brief Whole rows of the panel's native width in one draw buffer (before flush_max limits it).
 *  Targets without PSRAM use 8 lines (~3.8 KB per DMA buffer at 240 px width) to fit comfortably
 *  in contiguous internal DMA RAM alongside the LVGL object pool; PSRAM targets use 20 lines
 *  (matching CONFIG_DEVICE_SPI_LCD_FLUSH_MAX = 12800 B at 320 px width). */
#if defined(ESP_PLATFORM) && !defined(CONFIG_SPIRAM)
#define SYS_RENDER_BUF_LINES 8u
#else
#define SYS_RENDER_BUF_LINES 20u
#endif
/** @brief Draw buffers (double buffering) */
#define SYS_RENDER_BUF_COUNT 2u

/* ---- The render task (its stack and priority are set for the whole application when it is
 *      adapted; these are the values the module runs with until then) ---- */

/** @brief Stack of the render task (StackType_t units: bytes on ESP-IDF). LVGL's software
 * renderer and the label layout need about 4.4 KB; targets without PSRAM use 6 KB to leave
 * headroom alongside the internal-DRAM LVGL pool and DMA buffers. */
#if defined(ESP_PLATFORM) && !defined(CONFIG_SPIRAM)
#define SYS_RENDER_TASK_STACK 6144u
#else
#define SYS_RENDER_TASK_STACK 8192u
#endif
/** @brief Priority of the render task: equal to router work / console RX so periodic console
 * polling does not preempt a frame in progress */
#define SYS_RENDER_TASK_PRIORITY 5u
/** @brief Core the render task is pinned to on dual-core ESP targets (Core 0 runs BLE/esp_timer) */
#define SYS_RENDER_TASK_CORE     1
/** @brief Safety cap on render task sleep while RUNNING (ms); sys_render_unlock() wakes it
 * immediately on widget changes */
#define SYS_RENDER_TASK_SLEEP_MAX_MS 100u
/** @brief What sys_render_task_step returns when nothing is to be drawn: sleep until woken */
#define SYS_RENDER_TASK_SLEEP_FOREVER UINT32_MAX
