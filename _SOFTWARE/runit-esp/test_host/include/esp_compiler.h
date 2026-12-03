#pragma once
/* Host stand-in for ESP-IDF's esp_compiler.h. */
#ifndef likely
#define likely(x)   __builtin_expect(!!(x), 1)
#endif
#ifndef unlikely
#define unlikely(x) __builtin_expect(!!(x), 0)
#endif
/* newlib's sys/cdefs.h on the board. */
#ifndef __packed
#define __packed __attribute__((packed))
#endif
#ifndef __always_inline
#define __always_inline inline __attribute__((always_inline))
#endif
