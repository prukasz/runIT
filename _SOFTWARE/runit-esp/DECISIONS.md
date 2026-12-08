# runit-esp: decisions of the firmware project's build

- The runIT components' options are in their own `Kconfig.runit` tree with values in `runit.config`, apart from ESP-IDF's `sdkconfig` — every file includes `sdkconfig.h`, so a change there rebuilds the whole firmware; one header per component (`kconfig/<component>.h`) rebuilds only its includers (refused: ccache alone, which still preprocesses every file and links the build after each change).
- `tools/runit_config.py` uses ESP-IDF's `esp_kconfiglib` and menuconfig — the same parser, menus and file format as `sdkconfig`; refused: a parser of our own.
- `runit.config` keeps sdkconfig's `# default:` markers with the policy `kconfig` — a changed Kconfig default reaches the build at once, a value the user set stays (refused: ESP-IDF's policy `sdkconfig`, which keeps a stale default until `refresh-config`).
- A header is rewritten only when its text changes, and the build's generating step names the headers as byproducts — Ninja then rebuilds only the files whose header changed.
- A bool of `Kconfig.runit` is `1` or `0`, always defined — `#if CONFIG_X` and `if (CONFIG_X)` read it as the host tests' configs do.
- A missing `#include "kconfig/<component>.h"` is caught by the pre-commit check (`tools/check_change.py`) — `-Werror=undef` on the components fails in ESP-IDF's own headers.
- `idf.ps1` finds ESP-IDF itself and the VS Code tasks run it with `powershell.exe -ExecutionPolicy Bypass` — another machine needs no path edited and no execution policy changed (refused: the ESP-IDF extension's build-flash-monitor, one target per workspace setting).
- `.vscode/tasks.json` is in git, the rest of `.vscode/` not — the tasks are the project's, the settings each person's.
- One build folder and one `sdkconfig.<target>` per target (`build/` and `sdkconfig.esp32s3`, `build_esp32/` and `sdkconfig.esp32`), both sdkconfigs in git — everyone builds each chip with the same configuration, and switching targets rebuilds nothing (refused: one sdkconfig made locally from the defaults).
- `runit.config` is in git, like the two sdkconfigs — everyone builds the same options (refused: the Kconfig defaults alone, each machine's values its own).
