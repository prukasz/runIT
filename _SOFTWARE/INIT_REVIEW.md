# Przegląd: które inity mogą startować same (konstruktor)

**Werdykt:** pięć modułów może zniknąć z `runit_start`. Ich init tylko rejestruje się w tablicach statycznych albo startuje statyczne zasoby, więc kolejność nie ma znaczenia:

- `router_init`
- `sys_wifi_init`
- `vm_screen_adapter_init`
- prawie cały `vm_init`
- `vm_block_types_init`

Zostają w [runit.c](runit-esp/components/app/runit/runit.c) te, które czytają NVS, mają logikę kompozycji albo ich błąd ma trafić do historii błędów, a nie zatrzymać płytkę.

## Zasady konstruktora w tym repo (stan obecny)

- **Kiedy biegnie.** ESP-IDF woła konstruktory po `do_core_init` (flash, heap, PSRAM), a przed `do_secondary_init` i schedulerem (`esp_system/startup.c`).
- **Co jest dostępne.** Taski można tworzyć, ale ruszą dopiero ze schedulerem. `esp_timer` jeszcze nie działa, ale `board_timer` jest nasz: portMUX plus statyczny task startowany przy pierwszym `start`, więc działa.
- **Kolejność między plikami** jest nieokreślona. W konstruktorze wolno wołać tylko to, co ma statyczną inicjalizację:
  - `data_matrix_register` i `sys_event_subscribe` mają `portMUX_INITIALIZER_UNLOCKED` i są OK;
  - zasoby z `U_MUTEX_DEFINE` i `U_RINGBUFFER_DEFINE` tworzy cudzy konstruktor, więc nie wolno ich dotykać.
- **Błąd w konstruktorze** kończy się `err_boot`, czyli abortem. To dobre dla błędów builda (pełna tablica, zajęte ID), złe dla błędów czasu działania (NVS, sieć).
- **Już tak działają:**
  - `router_queue` (taski);
  - `sys_event` (lane'y);
  - `sys_device_policy`, `sys_device_remote`;
  - `sys_watch`, `sys_event_stream`;
  - `provider_uart`;
  - sloty `sys_device` i `sys_data_provider`.

## Mogą być konstruktorem

- [x] **`router_init` → do istniejącego `tasks_start` w [router_queue.c](runit-esp/components/core/router_queue/router_queue.c).** Robi tylko `data_matrix_register(&router_port)` (portMUX) i `router_request_init`, czyli `board_timer_init` i `start`. Jedyna zależność w `runit.c`: port musi być zarejestrowany przed `runit_data_matrix_setup`. Konstruktor to zapewnia.
- [x] **`sys_wifi_init` → do usunięcia.** Robi tylko `board_timer_init(&s_retry, retry_cb, NULL)`, czyli wypełnia dwa pola. Wystarczy statyczny inicjalizator: `static board_timer_t s_retry = {.fn = retry_cb}`. Nie trzeba nawet konstruktora.
- [x] **`vm_screen_adapter_init` → konstruktor.** Robi `sys_event_subscribe` (portMUX) i `vm_exec_add_hooks`, czyli statyczną tablicę bez blokady, wypełnianą przed startem VM.
  - Uwaga: kolejność hooków (`vm_sub_scan`, potem adapter ekranu) przestanie być określona. Dziś oba czytają ten sam stan po zamknięciu okna zapisów, więc kolejność nie powinna mieć znaczenia. Do sprawdzenia przy zmianie.
- [x] **`vm_init` bez retain → konstruktor w [vm_router.c](runit-esp/components/vm/vm_core/router/vm_router.c).**
  - Bez logiki:
    - `vm_block_types_init` (pętla po linker set, czysta);
    - `vm_event_init` i subskrypcja `on_safe` (portMUX);
    - `vm_sub_init` (`data_matrix_register` i hook);
    - `vm_exec_start` (`board_timer` i task).
  - **`vm_retain_init` zostaje jawny**, bo czyta NVS (`nvs_store_open` i `get`) po `nvs_store_init`. Wtedy w `runit.c` zamiast `vm_init()` jest `vm_retain_init()`.
  - Uwaga: `vm_exec` startuje swój task dynamicznie (`U_TASK_START_ON_CORE`). Przed schedulerem to działa, bo heap jest już gotowy. `router_queue` używa statycznych tasków, więc warto rozważyć `U_TASK_DEFINE` dla spójności.
- [x] **`vm_block_types_init`:** wchodzi w powyższy konstruktor. Można by też w ogóle zrezygnować z tablicy i szukać w linker secie, ale to zmiana wydajności, nie startu.

## Zostają jawne w `runit_start`

| Init | Dlaczego |
|---|---|
| `nvs_store_init("nvs")`, `nvs_store_init(runit)` | Logika: kasowanie i ponowny init przy złej partycji. Błąd `ERR_NVS_ERASED` ma trafić do historii, a nie skończyć się abortem. |
| `board_id_init` | Czyta NVS. `boot_id` i `build_id` dałoby się wyciągnąć do konstruktora, ale `esp_random` przed włączeniem RF jest słabszy, więc lepiej nie. |
| `sys_actions_init` | Otwiera NVS i zapisuje akcje wbudowane (`sys_actions_set`). |
| `sys_board_init` | Otwiera JSON w NVS. |
| `vm_retain_init` | Czyta NVS (patrz wyżej). |
| `sys_log_init` | Technicznie bez NVS (`read_cfg` to atomik z RAM). Ale przekierowuje `esp_log` na `log_vprintf` jeszcze przed `do_secondary_init`, więc logi startu ESP-IDF szłyby przez ring buffer i porty, zanim scheduler i ring z cudzego konstruktora są pewne. Nie polecam przenosić. |
| `runit_data_matrix_setup` | To jest kompozycja: sesje, Wi‑Fi z konfiguracji, MQTT (nazwa płytki po `board_id_init`), serwis BLE, połączenia portów, `sys_ble_start`. |
| `err_set_sink`, `sys_device_create_system`, `sys_board_boot`, `sys_board_boot_project` | Kolejność startu: sink po portach, GPIO przed profilem, profil przed projektem. |

Nie są initami startu: `sys_render_start` (startuje na żądanie ekranu) i `esp_gpio_adc_start` (na żądanie urządzenia).

## Po zmianie `runit_start` wyglądałby tak

```c
err_h nvs_err = nvs_store_init("nvs");
err_h project_err = nvs_store_init(CONFIG_SYS_ACTIONS_PARTITION);
err_report(board_id_init());
err_report(sys_actions_init());
err_report(sys_board_init());
err_report(sys_log_init());
err_report(vm_retain_init());
err_report(runit_data_matrix_setup());
err_set_sink(error_sink);
...
```

Do aktualizacji przy zmianie: `RUNIT.MD` (kolejność startu, lista portów rejestrowanych w konstruktorach), `ROUTER_QUEUE.MD`, `VM_CORE`/`vm_screen_adapter`/`SYS_WIFI` `.MD`, testy hosta, które wołają te inity jawnie.
