#pragma once
/* The Kconfig defaults of sys_screen/Kconfig for the host tests. Override with -D (the variants in host_test.json). */
#ifndef CONFIG_SYS_SCREEN_OBJECTS_MAX
#define CONFIG_SYS_SCREEN_OBJECTS_MAX 64
#endif
#ifndef CONFIG_SYS_SCREEN_SCREENS_MAX
#define CONFIG_SYS_SCREEN_SCREENS_MAX 3
#endif
#ifndef CONFIG_SYS_SCREEN_TEXT_MAX
#define CONFIG_SYS_SCREEN_TEXT_MAX 64
#endif
