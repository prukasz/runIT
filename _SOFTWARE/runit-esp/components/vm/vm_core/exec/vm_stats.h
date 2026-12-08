#pragma once
#include "kconfig/vm_core.h"
#include "utils.h"

/*
 * Pass statistics: the count and the time of the last completed pass (STATUS), and, with CONFIG_VM_PASS_PROFILE,
 * a log of where the time of the passes went (the phases, the slowest blocks), once per VM_PROFILE_WINDOW_MS.
 */

/** @brief Completed passes since the last reset of the statistics. */
uint32_t vm_exec_pass_count(void);

/** @brief Wall duration of the last completed pass in microseconds. */
uint32_t vm_exec_last_pass_us(void);

/** @brief Reset the pass statistics. */
void vm_exec_reset_stats(void);

/** @brief End of a pass. @p dur_us only counts when @p completed. With the profile on, also its log line. */
void vm_stats_pass_end(bool completed, uint32_t dur_us);

typedef enum vm_phase_e { VM_PH_EVENTS, VM_PH_BLOCKS, VM_PH_SAMPLE, VM_PH_RETAIN, VM_PH_COUNT } vm_phase_e;

#if CONFIG_VM_PASS_PROFILE
/** @brief Top of a pass (@p t0_us): the cycle time, and the start of the first phase. */
void vm_stats_pass_begin(uint64_t t0_us);
/** @brief End of a phase: the time since the end of the previous one (the clock read here). */
void vm_stats_phase_end(vm_phase_e phase);
/** @brief One block's call (a FOR counts its body). */
void vm_stats_block(uint16_t idx, uint8_t type, uint32_t us);
#else
static inline void vm_stats_pass_begin(uint64_t t0_us) { (void)t0_us; }
static inline void vm_stats_phase_end(vm_phase_e phase) { (void)phase; }
#endif
