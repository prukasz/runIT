/**
 * @file
 * @brief Diagnostic LVGL test screen for sys_render (separate from core LVGL driver glue).
 */
#pragma once
#include <stdbool.h>

#ifdef __cplusplus
extern "C" {
#endif

/** @brief Draws the built-in diagnostic screen (RGB swatches, border, animated bar & counter). */
void sys_render_lvgl_draw_test_screen(void);

/** @brief Deletes the test screen timer and clears references (safe when not active or deiniting). */
void sys_render_lvgl_clear_test_screen(bool delete_timer);

#ifdef __cplusplus
}
#endif
