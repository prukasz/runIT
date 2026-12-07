#pragma once
/* The VM's and the screen's defaults too: the adapter includes their headers. */
#include "../../vm_core/host/vm_core_host_config.h"
#include "../../../sys/sys_screen/host/sys_screen_host_config.h"
/* The Kconfig defaults of vm_screen_adapter/Kconfig for the host tests. Override with -D (variants in host_test.json). */
#ifndef CONFIG_VM_SCREEN_BINDS_MAX
#define CONFIG_VM_SCREEN_BINDS_MAX 32
#endif
#ifndef CONFIG_VM_SCREEN_CALLS_MAX
#define CONFIG_VM_SCREEN_CALLS_MAX 4
#endif
#ifndef CONFIG_VM_SCREEN_TEMPLATES_MAX
#define CONFIG_VM_SCREEN_TEMPLATES_MAX 8
#endif
#ifndef CONFIG_VM_SCREEN_TEMPLATE_SLOTS_MAX
#define CONFIG_VM_SCREEN_TEMPLATE_SLOTS_MAX 4
#endif
#ifndef CONFIG_VM_SCREEN_TEMPLATE_TEXT_MAX
#define CONFIG_VM_SCREEN_TEMPLATE_TEXT_MAX 64
#endif
