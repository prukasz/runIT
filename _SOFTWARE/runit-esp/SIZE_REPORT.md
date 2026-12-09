# Rozmiar firmware: RAM i flash per moduł

Źródło: `build/runIT.map` (ESP32-S3, `sdkconfig.esp32s3`, build z 2026-12-09 15:08), `esp_idf_size` (per archiwum i per plik) oraz własny parser mapy (per symbol). Liczby w KiB (1 KiB = 1024 B). „Flash” = wszystko, co siedzi w obrazie (kod, rodata, inicjalizatory `.data`, kod IRAM). „RAM” = statyczny wewnętrzny RAM (`.bss` + `.data` + kod w IRAM/DIRAM). Alokacje w czasie pracy (heap) opisuje §5 osobno.

§1–§5 i §7 opisują build sprzed wyłączenia nieużywanych opcji Wi-Fi i BLE i sprzed przeniesienia tablic do PSRAM; wynik obu zmian, zmierzony na obu targetach, podaje §0.

## 0. Po wyłączeniu nieużywanych opcji Wi-Fi i BLE

Wyłączone w `sdkconfig.esp32s3` i `sdkconfig.esp32` (uzasadnienie w `sdkconfig.defaults`): SoftAP, WPA3-OWE, SAE-PK, Enterprise, TLS klienta WPA, GMAC, zapis Wi-Fi w NVS, IPv6, serwer DHCP; w NimBLE funkcje BT 5 (rozszerzony advertising, PHY 2M i Coded), prywatność hosta, DTM, szyfrowanie w kontrolerze i 12 przykładowych serwisów. WPA3-SAE (STA) zostaje. `device_testdev` jest nadal linkowany (`CONFIG_DEVICE_TESTDEV` domyślnie włączony).

| | ESP32-S3 | ESP32 (WROVER) |
|---|--:|--:|
| Obraz aplikacji | **1609.5 KiB** (1 648 140 B), −144.4 KiB | **1558.6 KiB** (1 595 968 B), −108.4 KiB |
| — kod `.flash.text` | 1175.4 KiB, −128.6 | 1132.8 KiB, −98.1 |
| — `.flash.rodata` | 301.0 KiB, −12.0 | 287.2 KiB, −10.3 |
| Partycja `factory` 2048 KiB | 78.6 % (zostaje ~438 KiB) | 76.1 % |
| Wewnętrzny RAM danych | DIRAM 261.5 KiB, −5.6 KiB (78.3 %, zostaje 72.3 KiB) | DRAM 81.4 KiB, −0.1 KiB; PSRAM `.bss` −1.7 KiB |

Największe spadki na S3 (KiB, flash razem / wewnętrzny RAM):

| Archiwum | Flash | RAM | Co |
|---|--:|--:|---|
| `liblwip.a` | −34.3 | −1.5 | IPv6, serwer DHCP |
| `libwpa_supplicant.a` | −32.3 | −0.1 | OWE, SAE-PK, Enterprise, SoftAP, TLS klienta |
| `libnet80211.a` | −29.3 | −0.1 | SoftAP |
| `libtfpsacrypto.a` | −21.9 | −0.1 | kryptografia Enterprise / OWE / GMAC |
| `libbtdm_app.a` (kontroler BT) | −15.2 | **−3.8** | szyfrowanie w kontrolerze, DTM, PHY 2M i Coded |
| `libbt.a` (NimBLE) | −2.7 | – | prywatność, DTM, serwisy przykładowe |
| stringi (`esp_stdio`) | −2.4 | – | |
| `libesp_netif.a` | −1.2 | – | IPv6, DHCP serwer |

### 0.1 Tablice w PSRAM

`CONFIG_SPIRAM_ALLOW_BSS_SEG_EXTERNAL_MEMORY` włączone też na S3, więc `U_PSRAM_BSS` działa na obu targetach. Oznaczone są stan i ustawienia modułów, dotykane tylko przez taski i poza gorącymi ścieżkami: `s_cl` (sys_watch_client), `s_track` (vm_sub), `s_watch`, `s_mgr` (sys_mqtt_link), rekordy błędów `sys_log` (wydzielone z `s_log`, którego blokada i opcje zostają w wewnętrznym RAM), `s_pol` (sys_device_policy), `s_state` (sys_session), `s_retain` (vm_retain), `s_templates` (vm_screen_template), `s_wifi` i `s_found` (sys_wifi), `s_pm` (sys_power_manager: wartości domyślne daje start), `s_objs` (sys_screen), `s_binds` (vm_screen_adapter). Ta sama opcja przenosi `.bss` bibliotek Wi-Fi, lwIP i WPA z ESP-IDF.

| | ESP32-S3 | ESP32 (WROVER) |
|---|--:|--:|
| Wewnętrzny RAM danych | DIRAM 221.7 KiB, **−39.8 KiB** (66.4 %, zostaje 112.1 KiB) | DRAM 72.5 KiB, **−8.9 KiB** (59.6 %, zostaje 49.2 KiB) |
| PSRAM `.bss` | 39.9 KiB (runIT 27.0, Wi-Fi / lwIP / WPA 12.9) | 42.0 KiB, +8.9 |
| Obraz aplikacji | 1606.3 KiB, −3.2 (inicjalizator `s_log` i `s_pm`) | 1555.1 KiB, −3.4 |

Zostają w wewnętrznym RAM: tablice z semaforami statycznymi, `portMUX` lub operacjami atomowymi (`s_slots` sys_device, sys_data_provider i data_matrix, `s_blocks` err_pool, `s_event`) i gorące tablice VM (`g_vm_dyn`, `s_frames`, `s_list`).

### 0.2 Przerwania SPI i ringbuf we flash

Żadne przerwanie runIT nie jest IRAM (GPIO, UART i SPI instalowane bez `ESP_INTR_FLAG_IRAM`), więc `SPI_MASTER_ISR_IN_IRAM=n` i `RINGBUF_PLACE_ISR_FUNCTIONS_INTO_FLASH=y` nie zmieniają zachowania. S3: DIRAM **−10.6 KiB** (zostaje 122.7 KiB), flash +11.2 KiB.

## 1. Podsumowanie

| Pamięć | Zajęte | Limit | % |
|---|--:|--:|--:|
| Obraz aplikacji (flash) | 1754 KiB (1 796 032 B) | partycja `factory` 2048 KiB | 85.6 % (zostaje ~294 KiB) |
| — kod `.flash.text` | 1304 KiB | | |
| — `.flash.rodata` | 313 KiB | | |
| DIRAM (wewn. RAM danych + kodu) | 267 KiB | 333.8 KiB | 80.0 % (zostaje 66.7 KiB na heap) |
| — `.bss` | 146.5 KiB | | |
| — kod w DIRAM (`.text`) | 89.9 KiB | | |
| — `.data` | 30.7 KiB | | |
| IRAM (16 KiB bloku wektorów i kodu) | 16 KiB | 16 KiB | **100 %** |
| PSRAM statycznie (`.ext_ram.bss`) | 0 | 8 MiB | 0 % |

Najważniejsze wnioski (szczegóły i oszczędności w §6):

1. **Wewnętrzny RAM jest ciasny**: 80 % DIRAM zajęte statycznie, zostaje ~67 KiB na heap, z którego jeszcze Wi-Fi, BT controller, taski IDF i LVGL biorą swoje w czasie pracy.
2. **runIT sam zajmuje ~134 KiB statycznego RAM** (połowa zajętego DIRAM), z czego **64 KiB to 14 statycznych stosów tasków**.
3. **`U_PSRAM_BSS` na S3 nic nie robi**: `CONFIG_SPIRAM_ALLOW_BSS_SEG_EXTERNAL_MEMORY` jest wyłączone w `sdkconfig.esp32s3` (włączone tylko w `sdkconfig.esp32`), więc ~18 KiB tablic oznaczonych do PSRAM leży w wewnętrznym RAM.
4. **Flash zjada stos sieciowy**: Wi-Fi + lwIP + WPA + crypto = **541 KiB (31 % obrazu)**, LVGL 328 KiB, Bluetooth 177 KiB. Kod runIT to ~291 KiB (17 %).
5. **106 KiB stringów** (logi, asercje, ścieżki plików) — mapa przypisuje je w całości do `esp_stdio`, bo linker scala wszystkie `.rodata.*.str1.4` w pierwszą sekcję wejściową.
6. Firmware jest kompilowany z **`-Og` (`CONFIG_COMPILER_OPTIMIZATION_DEBUG`)** i z pełnymi asercjami — to podnosi rozmiar całego kodu.

## 2. Grupy (cały obraz)

| Grupa | Flash kod | Flash rodata | Kod w IRAM/DIRAM | `.data` | `.bss` | **Flash razem** | **RAM razem** |
|---|--:|--:|--:|--:|--:|--:|--:|
| IDF Wi-Fi + lwIP + WPA + crypto | 478.6 | 42.5 | 7.0 | 7.7 | 15.2 | **535.8** | 29.9 |
| LVGL | 250.7 | 77.1 | – | 0.1 | 0.5 | **327.9** | 0.6 |
| IDF system / sterowniki / libc / FreeRTOS | 187.7 | 20.6 | 75.8 | 14.8 | 3.1 | **298.9** | **93.6** |
| IDF Bluetooth (NimBLE + controller) | 135.9 | 19.9 | 21.1 | 0.7 | 0.9 | **177.5** | 22.6 |
| Stringi scalone (`esp_stdio`, w praktyce wszystkie moduły) | 1.1 | 103.5 | – | – | – | **104.7** | – |
| **runIT sys** | 94.0 | 17.0 | – | 4.6 | 66.6 | **115.6** | **71.2** |
| **runIT devices** | 71.2 | 19.1 | 0.1 | 2.3 | 4.3 | **92.7** | 6.8 |
| **runIT vm** | 55.8 | 8.0 | – | 0.0 | 20.3 | **63.9** | **20.4** |
| **runIT core / app** | 12.8 | 2.0 | – | 0.3 | 26.4 | **15.2** | **26.8** |
| **runIT providers** | 2.9 | 0.4 | – | – | 8.9 | **3.3** | 8.9 |
| **runIT razem** | 236.9 | 46.5 | 0.1 | 7.2 | 126.7 | **290.8** | **134.0** |

Rodata modułów runIT jest zaniżona: ich stringi formatów (`printf`, logi) siedzą w wierszu „Stringi scalone”.

### Największe archiwa IDF / bibliotek (flash)

| Archiwum | Flash | RAM | Co to jest |
|---|--:|--:|---|
| `liblvgl__lvgl.a` | 327.9 | 0.6 | LVGL 9.3 |
| `libnet80211.a` | 143.3 | 8.7 | Wi-Fi MAC (blob) |
| `libesp_stdio.a` | 104.7 | 0.0 | w praktyce: scalone stringi całego firmware (§4) |
| `liblwip.a` | 100.0 | 3.6 | TCP/IP (z IPv6) |
| `libtfpsacrypto.a` | 95.4 | 0.7 | PSA crypto / mbedTLS (WPA3-SAE, TLS) |
| `libbtdm_app.a` | 94.0 | 20.8 | BT controller (blob), **20 KiB kodu w IRAM** |
| `libbt.a` | 80.0 | 1.5 | NimBLE host |
| `libwpa_supplicant.a` | 78.2 | 1.7 | WPA/WPA2/WPA3, SoftAP |
| `libpp.a` | 62.0 | 5.0 | Wi-Fi PHY/PP (blob) |
| `libesp_hw_support.a` | 35.9 | 13.3 | 12.3 KiB kodu w IRAM |
| `libphy.a` | 35.5 | 8.3 | RF PHY |
| `libfreertos.a` | 23.6 | 10.0 | 5.9 KiB kodu w IRAM |
| `libspi_flash.a` | 22.2 | 18.8 | 11.6 KiB kodu w IRAM + 7.1 KiB `.data` (5 KiB stringów w DRAM) |
| `libc.a` (picolibc) | 21.1 | 0.0 | |
| `libnvs_flash.a` | 15.9 | 0.0 | |
| `libesp_driver_uart.a` | 15.7 | 0.4 | |
| `libheap.a` | 11.8 | 7.2 | 7.2 KiB kodu w IRAM |

## 3. Moduły runIT

Kolejność w tabeli: od największego flash. Wartości w KiB, „–” = 0.

### sys

| Moduł | Flash razem | kod | rodata | .data | .bss (RAM) | RAM razem |
|---|--:|--:|--:|--:|--:|--:|
| sys_ble | 14.6 | 12.1 | 1.5 | 1.0 | 6.4 | 7.4 |
| sys_mqtt | 14.1 | 11.5 | 2.6 | 0.0 | 2.9 | 2.9 |
| sys_power_manager | 13.0 | 11.2 | 1.5 | 0.3 | 0.1 | 0.5 |
| sys_device | 10.4 | 8.6 | 1.8 | 0.0 | 8.5 | 8.5 |
| sys_render | 7.2 | 6.2 | 1.0 | – | 8.4 | 8.4 |
| sys_session | 5.9 | 5.2 | 0.7 | 0.0 | 1.1 | 1.1 |
| sys_actions | 5.7 | 4.4 | 1.4 | – | 0.1 | 0.1 |
| sys_log | 5.0 | 1.6 | 0.2 | 3.2 | – | 3.2 |
| sys_device_remote | 4.3 | 3.9 | 0.4 | 0.0 | 5.4 | 5.5 |
| sys_wifi | 4.3 | 3.7 | 0.6 | – | 1.2 | 1.2 |
| sys_screen | 4.3 | 3.4 | 0.9 | – | 0.3 | 0.3 |
| sys_watch | 4.2 | 3.6 | 0.5 | 0.0 | 10.9 | 11.0 |
| sys_system | 3.1 | 2.5 | 0.6 | – | 0.1 | 0.1 |
| sys_io_contract | 2.9 | 2.5 | 0.4 | – | – | – |
| sys_event | 2.6 | 2.4 | 0.3 | 0.0 | 11.7 | 11.7 |
| sys_device_policy | 2.6 | 2.3 | 0.3 | 0.0 | 6.4 | 6.4 |
| sys_data_provider | 2.6 | 2.1 | 0.4 | 0.0 | 2.8 | 2.8 |
| sys_i2c_contract | 1.5 | 1.0 | 0.5 | – | – | – |
| sys_event_stream | 1.4 | 1.1 | 0.3 | 0.0 | 0.2 | 0.2 |
| sys_tcp | 1.2 | 1.0 | 0.1 | – | – | – |
| sys_spi_contract | 1.1 | 0.8 | 0.4 | – | – | – |
| sys_board | 1.0 | 0.8 | 0.2 | – | 0.0 | 0.0 |
| sys_uart_contract | 1.0 | 0.9 | 0.1 | – | – | – |
| sys_display_contract | 0.5 | 0.3 | 0.2 | – | – | – |
| sys_power_contract | 0.3 | 0.2 | 0.1 | – | – | – |
| sys_device_event_contract | 0.3 | 0.2 | 0.1 | – | – | – |
| sys_device_router | 0.3 | 0.2 | 0.0 | – | – | – |
| sys_device_timer | 0.2 | 0.2 | 0.0 | – | – | – |

### devices

| Moduł | Flash razem | kod | rodata | .data | .bss (RAM) | RAM razem |
|---|--:|--:|--:|--:|--:|--:|
| **device_testdev** | **21.5** | 16.4 | 5.1 | – | – | – |
| device_esp_gpio | 13.2 | 8.9 | 2.0 | 2.3 | 4.3 | 6.7 |
| device_drv8962 | 5.8 | 4.9 | 1.0 | – | – | – |
| device_esp_uart | 5.7 | 4.5 | 1.1 | – | – | – |
| device_spi_lcd | 5.1 | 3.9 | 1.2 | – | – | – |
| device_ads7128 | 5.0 | 4.1 | 0.9 | – | – | – |
| device_esp_spi | 4.2 | 3.4 | 0.8 | – | – | 0.0 |
| device_dc_motor | 4.2 | 3.3 | 0.8 | – | – | – |
| device_tca6424a | 4.0 | 3.1 | 0.9 | – | – | – |
| device_ap33772s | 3.9 | 3.1 | 0.8 | – | – | – |
| device_esp_i2c | 3.9 | 2.9 | 1.0 | – | – | – |
| device_tps55289 | 3.8 | 3.1 | 0.8 | – | – | – |
| device_ina3221 | 3.2 | 2.6 | 0.6 | – | – | – |
| device_servo | 3.0 | 2.5 | 0.6 | – | – | – |
| device_pca9685 | 2.8 | 2.1 | 0.7 | – | – | – |
| device_dac53202 | 2.2 | 1.6 | 0.6 | – | – | – |
| device_power_mux | 1.3 | 1.0 | 0.3 | – | – | – |

Urządzenia nie mają statycznego RAM (kontekst instancji to `calloc` w `sys_device_registry`), poza `device_esp_gpio` (stos taska ADC 4 KiB + `s_gpio` 2.3 KiB w `.data`).

### vm

| Moduł | Flash razem | kod | rodata | .data | .bss (RAM) | RAM razem |
|---|--:|--:|--:|--:|--:|--:|
| vm_blocks | 31.3 | 27.5 | 3.7 | – | – | – |
| vm_core | 27.8 | 23.9 | 3.9 | 0.0 | 19.3 | 19.3 |
| vm_screen_adapter | 4.9 | 4.5 | 0.4 | – | 1.1 | 1.1 |

### core / app

| Moduł | Flash razem | kod | rodata | .data | .bss (RAM) | RAM razem |
|---|--:|--:|--:|--:|--:|--:|
| router_queue | 3.7 | 3.3 | 0.4 | 0.0 | 19.3 | 19.3 |
| errors | 2.8 | 2.5 | 0.3 | 0.0 | 1.1 | 1.1 |
| data_matrix | 2.4 | 2.0 | 0.4 | 0.0 | 1.5 | 1.5 |
| nvs_store | 1.9 | 1.6 | 0.3 | – | 0.1 | 0.1 |
| runit | 1.6 | 1.0 | 0.3 | 0.3 | 0.3 | 0.5 |
| board_id | 0.8 | 0.8 | 0.0 | 0.0 | 0.0 | 0.1 |
| timer | 0.7 | 0.7 | – | 0.0 | 4.1 | 4.1 |
| router | 0.6 | 0.4 | 0.2 | – | – | – |
| time | 0.3 | 0.3 | – | – | – | – |
| core | 0.3 | 0.2 | 0.0 | – | 0.0 | 0.0 |
| cmd | 0.1 | 0.0 | 0.1 | – | – | – |
| crc, main | < 0.1 | | | | | |

### providers

| Moduł | Flash razem | kod | rodata | .data | .bss (RAM) | RAM razem |
|---|--:|--:|--:|--:|--:|--:|
| provider_console | 1.1 | 1.0 | 0.1 | – | 8.9 | 8.9 |
| provider_ble | 0.8 | 0.7 | 0.1 | – | – | – |
| provider_mqtt | 0.8 | 0.7 | 0.1 | – | – | – |
| provider_uart | 0.6 | 0.5 | 0.0 | – | 0.1 | 0.1 |

## 4. Największe pojedyncze elementy

### 4.1 Statyczny RAM runIT (symbole ≥ 1 KiB)

**Stosy tasków (statyczne, wewnętrzny RAM): 14 stosów = 64.0 KiB**

| Stos | B | Moduł |
|---|--:|---|
| `_s_task_stack` (render) | 8192 | sys_render |
| `_router_urgent_task_h_stack` | 6144 | router_queue |
| `_router_work_task_h_stack` | 6144 | router_queue |
| `_vm_exec_task_h_stack` | 6144 | vm_core (vm_exec) |
| `_adc_processing_task_stack` | 4096 | device_esp_gpio |
| `_ble_task_h_stack` | 4096 | sys_ble |
| `_board_timer_task_h_stack` | 4096 | timer |
| `_console_rx_task_h_stack` | 4096 | provider_console |
| `_sys_device_policy_task_h_stack` | 4096 | sys_device_policy |
| `_sys_device_remote_task_h_stack` | 4096 | sys_device_remote |
| `_sys_event_task_DEVICE_stack` | 4096 | sys_event |
| `_sys_event_task_SYS_stack` | 4096 | sys_event |
| `_console_tx_task_h_stack` | 3072 | provider_console |
| `_vm_retain_task_h_stack` | 3072 | vm_core (vm_retain) |

**Tablice i bufory**

| Symbol | B | Moduł | Uwagi |
|---|--:|---|---|
| `s_slots` | 8704 | sys_device (sys_device_slots.c) | największa tablica runIT |
| `s_cl` | 6456 | sys_watch (sys_watch_client.c) | `U_PSRAM_BSS`, w PSRAM po §0.1 |
| `s_track` | 4612 | vm_core (vm_sub.c) | `U_PSRAM_BSS`, w PSRAM po §0.1 |
| `s_watch` | 4560 | sys_watch | `U_PSRAM_BSS`, w PSRAM po §0.1 |
| `_router_work_rb_storage` | 4096 | router_queue | ring buffer |
| `s_log` | 3232 | sys_log | **`.data`** — kosztuje też 3.2 KiB flash na inicjalizator |
| `s_mgr` | 2888 | sys_mqtt (sys_mqtt_link.c) | `U_PSRAM_BSS`, w PSRAM po §0.1 |
| `s_slots` | 2688 | sys_data_provider | |
| `s_gpio` | 2368 | device_esp_gpio | **`.data`** |
| `s_console` | 1608 | provider_console | |
| `s_slots` | 1536 | data_matrix | |
| `s_event` | 1296 | sys_event | |
| `s_pol` | 1216 | sys_device_policy | |
| `s_state` | 1156 | sys_session | |
| `s_retain` / `s_frames` | 1064 / 1040 | vm_core | |
| `s_dispatch` | 1032 | router_queue | |
| 7 × ring buffer 1 KiB | 7168 | router_queue (urgent), vm_override, sys_device_policy, sys_device_remote, sys_event ×2, errors (`s_blocks`) | |
| `s_cl` | 972 | sys_ble_central | **`.data`** |

### 4.2 Flash: największe elementy

| Element | KiB | Gdzie |
|---|--:|---|
| Scalone stringi (`.rodata.*.str1.4`; 99 KiB samych stringów, reszta to wyrównanie) | 103.4 | wszystkie moduły, przypisane do `esp_stdio` |
| — formaty `ESP_LOG` (`E (%lu) %s: …`) | 30.6 | 580 stringów |
| — wyrażenia asercji (`assert`, `configASSERT`) | 16.4 | 457 stringów |
| — ścieżki plików (`__FILE__`) | 11.0 | 212 stringów |
| — pozostałe (printf, nazwy, komunikaty) | 41.0 | |
| LVGL: blendery formatów koloru | ~105 | `lv_draw_sw_blend_to_*`: argb8888 20.2, rgb565_swapped 12.0, al88 11.5, argb8888_premultiplied 11.4, rgb565 11.4, i1 9.7, rgb888 8.2, l8 7.2 |
| LVGL: 4 fonty Montserrat | 68.1 | 24 px 28.0, 16 px 15.5, 14 px 13.3, 12 px 11.2 (każdy z tablicą kerningu 2.9 KiB) |
| LVGL: widgety | | chart 7.1, textarea 5.4, buttonmatrix 4.7, arc 3.8, bar 2.9, slider 2.6, keyboard 2.1 |
| `device_testdev` | 21.5 | urządzenie testowe; `CONFIG_DEVICE_TESTDEV=n` w `runit.config` usuwa je z obrazu |
| BT controller: string wersji | 8.9 | `btdm_controller_get_compile_version.str1.1` (blob) |
| Tablice AES (FT0–3, RT0–3) | 8.0 | tfpsacrypto |

Największe funkcje runIT (kod): `vm_expr_eval_f` 3.5 KiB, `vm_device_run` 3.0, `vm_blk_counter` 2.1, `vm_blk_timer` 1.6, `vm_blk_increment` 1.6, `vm_blk_for` 1.4, `vm_sub walk` 1.4, `vm_block_create` 1.3, `vreg_take` (sys_power_manager) 1.3, `vm_expr_eval_bit` 1.1, `vm_blk_clock` 1.1, `vm_exec_run_range` 1.0, `CONTRACT_DISPLAY_w_OP_FLUSH_body` (spi_lcd) 1.0. Kod runIT jest rozłożony równo — brak pojedynczego „potwora”.

### 4.3 Kod w wewnętrznym RAM (IRAM 16 KiB + DIRAM `.text` 89.9 KiB = 105.9 KiB)

To największy pojedynczy „konsument” wewnętrznego RAM po stosach. runIT nie ma tu nic; wszystko to IDF:

| Archiwum | KiB w IRAM/DIRAM | Opcja, która to steruje |
|---|--:|---|
| `libbtdm_app.a` (BT controller) | 19.6 | `CONFIG_BT_CTRL_RUN_IN_FLASH_ONLY` (zostaje wyłączone: BLE przy zapisie flash gubiłoby pakiety) |
| `libesp_hw_support.a` | 12.3 | `ESP_HW_SUPPORT_FUNC_IN_IRAM`, `RTC_*_IN_IRAM`, `ESP_PERIPH_CTRL_FUNC_IN_IRAM`… |
| `libspi_flash.a` | 11.6 | wymagane (operacje na flash przy wyłączonym cache) |
| `libheap.a` | 7.2 | `CONFIG_HEAP_PLACE_FUNCTION_INTO_FLASH` (wyłączone) |
| `libfreertos.a` | 5.9 | `CONFIG_FREERTOS_PLACE_FUNCTIONS_INTO_FLASH` |
| `libesp_hal_mspi.a` | 5.2 | wymagane |
| `libphy.a` | 5.0 | `CONFIG_ESP_PHY_IRAM_OPT=y` |
| `libesp_driver_spi.a` | 4.6 | `CONFIG_SPI_MASTER_ISR_IN_IRAM=y`, `CONFIG_SPI_SLAVE_ISR_IN_IRAM=y` |
| `libesp_system.a` | 3.5 | |
| `libesp_libc.a` | 3.5 | `CONFIG_LIBC_MISC_IN_IRAM`, `LIBC_LOCKS_PLACE_IN_IRAM` |
| `libesp_hal_gpspi.a` | 3.2 | (SPI ISR w IRAM) |
| `libesp_ringbuf.a` | 2.8 | `CONFIG_RINGBUF_PLACE_*` |
| `libxtensa.a`, `libhal.a`, `libesp_psram.a`, `libesp_timer.a`, `liblog.a` | ~8 | `ESP_TIMER_IN_IRAM`, `LOG_IN_IRAM` |

## 5. RAM w czasie pracy (heap) — poza mapą

Mapa nie pokazuje alokacji dynamicznych. Najważniejsze z kodu i `sdkconfig`:

| Kto | Ile | Skąd / gdzie |
|---|--:|---|
| sys_render: pula LVGL | 32–200 KiB | `CONFIG_SYS_RENDER_HEAP_BYTES_MIN/MAX` (sys_render `Kconfig.runit`), `board_mem_alloc` (caps z konfiguracji: PSRAM lub wewn.) |
| sys_render: bufory rysowania | zależnie od wyświetlacza | `board_mem_alloc` z `BOARD_MEM_DMA` (na S3 może być PSRAM) |
| vm_store pula programu | zależnie od programu | `heap_caps_malloc(..., VM_STORE_HEAP_CAPS)` |
| vm_obj_dyn | zależnie od programu | `heap_caps_calloc(..., VM_DYN_HEAP_CAPS)` |
| Instancje urządzeń | `ctx_size` każdego typu | `calloc` w `sys_device_registry.c` (wewn. RAM: `SPIRAM_USE_MALLOC` wyłączone) |
| esp_uart rx/tx (na port) | 4 + 3 KiB stosu | `xTaskCreate` (dynamicznie) |
| sys_mqtt worker | 4 KiB stosu | `xTaskCreate` przy pierwszym CONNECT |
| sys_ble: definicje GATT | małe | `calloc` |
| Taski IDF | ~25 KiB | main 3.5, esp_timer 3.5, sys_evt 2.25, tcpip 3, NimBLE host 4, BT controller, Wi-Fi, IPC ×2, idle ×2 |
| Wi-Fi / lwIP bufory | dziesiątki KiB | `SPIRAM_TRY_ALLOCATE_WIFI_LWIP=y` → w PSRAM |
| NimBLE pamięć | | `BT_NIMBLE_MEM_ALLOC_MODE_EXTERNAL=y` → w PSRAM |
| BT controller | ~30+ KiB wewn. | po `esp_bt_controller_init`, zawsze wewnętrzny |

Po starcie zostaje ~67 KiB wewnętrznego heap, z czego BT controller, taski IDF, instancje urządzeń i (gdy wybrano wewnętrzną) pula LVGL biorą większość. Faktyczny zapas trzeba odczytać na płytce (`heap_caps_get_free_size(MALLOC_CAP_INTERNAL)` i `..._largest_free_block`, które firmware już loguje przy starcie i przy każdym połączeniu).

## 6. Gdzie są oszczędności (od największej)

Wartości „zmierzone” pochodzą z mapy; „szacunek” wymaga przebudowania, żeby potwierdzić.

### Wewnętrzny RAM

| # | Zmiana | Oszczędność | Koszt / ryzyko |
|---|---|--:|---|
| 1 | Zmierzyć high-water-mark 14 statycznych stosów (`uxTaskGetStackHighWaterMark`) i przyciąć | 64 KiB w puli; realnie **10–25 KiB** (szacunek) | potrzebny pomiar na płytce w najgorszym scenariuszu |
| 2 | `CONFIG_HEAP_PLACE_FUNCTION_INTO_FLASH`, `CONFIG_FREERTOS_PLACE_FUNCTIONS_INTO_FLASH`, `RINGBUF_PLACE_*_INTO_FLASH`, `LOG_IN_IRAM=n` | **~15–18 KiB** (zmierzone rozmiary archiwów w IRAM) | wolniejsze; malloc/log z ISR przy wyłączonym cache niedozwolone |
| 3 | `s_gpio` (esp_gpio, 2.3 KiB), `s_cl` (ble_central, 1 KiB) z `.data` do `.bss` (inicjalizacja w kodzie) lub `const` dla części stałej | RAM bez zmian, **3.3 KiB flash** | mała zmiana kodu |

### Flash

| # | Zmiana | Oszczędność | Koszt / ryzyko |
|---|---|--:|---|
| 1 | `-Os` zamiast `-Og` (`CONFIG_COMPILER_OPTIMIZATION_SIZE`) | szacunek **10–20 % kodu** (~130–250 KiB) | gorsze debugowanie (zmienne „optimized out”) |
| 2 | `CONFIG_COMPILER_OPTIMIZATION_ASSERTIONS_SILENT` | **~27 KiB** (zmierzone: wyrażenia + ścieżki) + kod wywołań | przy asercji brak tekstu i pliku, tylko adres |
| 3 | LVGL: wyłączyć blendery nieużywanych formatów w `lv_conf.h` (`LV_DRAW_SW_SUPPORT_AL88`, `_I1`, `_L8`, `_ARGB8888_PREMULTIPLIED` = 0; ARGB8888 tylko jeśli żadna warstwa/obraz go nie potrzebuje) | **~40 KiB**, z ARGB8888 **~60 KiB** (zmierzone) | wyświetlacz i warstwy RGB565/RGB888 zostają |
| 4 | Logi: `CONFIG_LOG_MAXIMUM_LEVEL` na WARN (teraz INFO) | część z 30.6 KiB formatów `ESP_LOG` + kod wywołań | brak logów I |
| 5 | `CONFIG_DEVICE_TESTDEV=n` w `runit.config` | **21.5 KiB** (zmierzone) | testy na sprzęcie (`tools/test_*.py`, `--smoke`) go potrzebują |
| 6 | Fonty: 4 rozmiary Montserrat = 68 KiB; mniej rozmiarów lub fonty z ograniczonym zestawem glifów (np. tylko ASCII + symbole z `lv_font_conv`) | **15–40 KiB** | `SYS_SCREEN_FONT_*` w aplikacji i firmware zmieniają się razem; ekran testowy `sys_render_test_screen.c` używa 12/16/24 |
| 7 | LVGL: widgety bez użycia w `sys_screen` (chart 7.1, keyboard + buttonmatrix + textarea 12.2 KiB) | do **19 KiB** | tylko jeśli ekrany ich nie oferują |

## 7. ESP32 (WROVER) dla porównania

`build_esp32/runIT.map` (build z 15:07): obraz 1667 KiB, IRAM 106.9 / 128 KiB (83.5 %), DRAM 81.5 / 121.7 KiB (67 %), **PSRAM `.bss` 34.8 KiB** — tam `U_PSRAM_BSS` i `SPIRAM_ALLOW_BSS_SEG_EXTERNAL_MEMORY` działają, a statyczne tablice IDF (Wi-Fi/lwIP/NimBLE) też są w PSRAM.

## 8. Jak powtórzyć

```
python -m esp_idf_size build/runIT.map                         # podsumowanie
python -m esp_idf_size --archives build/runIT.map              # per moduł
python -m esp_idf_size --archive-details libvm_core.a build/runIT.map   # per symbol jednego modułu
python -m esp_idf_size --diff build/runIT.map <stara mapa>     # porównanie po zmianie
```

`python` = `C:\Espressif\tools\python\v6.1\venv\Scripts\python.exe`. Stringi scalone: zrzut `.flash.rodata` (`xtensa-esp-elf-objcopy -O binary --only-section=.flash.rodata`) od adresu sekcji `.rodata.register_auxiliary.str1.4` z mapy.
