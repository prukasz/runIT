# runit-esp: decisions of the firmware project's build

- The runIT components' options are in their own `Kconfig.runit` tree with values in `runit.config`, apart from ESP-IDF's `sdkconfig` — every file includes `sdkconfig.h`, so a change there rebuilds the whole firmware; one header per component (`kconfig/<component>.h`) rebuilds only its includers (refused: ccache alone, which still preprocesses every file and links the build after each change).
- `tools/runit_config.py` uses ESP-IDF's `esp_kconfiglib` and menuconfig — the same parser, menus and file format as `sdkconfig`; refused: a parser of our own.
- `runit.config` keeps sdkconfig's `# default:` markers with the policy `kconfig` — a changed Kconfig default reaches the build at once, a value the user set stays (refused: ESP-IDF's policy `sdkconfig`, which keeps a stale default until `refresh-config`).
- A header is rewritten only when its text changes, and the build's generating step names the headers as byproducts — Ninja then rebuilds only the files whose header changed.
- A bool of `Kconfig.runit` is `1` or `0`, always defined — `#if CONFIG_X` and `if (CONFIG_X)` read it as the host tests' configs do.
- A missing `#include "kconfig/<component>.h"` is caught by the pre-commit check (`tools/check_change.py`) — `-Werror=undef` on the components fails in ESP-IDF's own headers.
- `runit.config` is not tracked, like `sdkconfig` — the shipped values are the Kconfig defaults; a board's own values stay on its machine.
