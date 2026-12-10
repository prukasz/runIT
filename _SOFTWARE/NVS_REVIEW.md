# Przegląd: trwały zapis projektu i ustawień w NVS

**Werdykt:** warstwa `nvs_store` jest poprawna. Krytyczne są dwie rzeczy: brak miejsca (jedna partycja `nvs`, 24 KiB, na cały projekt) i brak atomowości zapisu projektu (kilkanaście rekordów zapisywanych po kolei, bez znacznika zatwierdzenia).

## Krytyczne

- [x] **1. Pojemność 24 KiB.** Do użytku jest ok. 20 KB (5 stron × 126 wpisów × 32 B; jedna strona zostaje na GC). Średni projekt to szacunkowo 25–30 KB: PHY ok. 2 KB, BOARD do 4 KB, JSON profilu, ekrany do 4 KB, VM 2–5 × 3,5 KB, urządzenia, retain, akcje. Do tego nadpisanie rekordu wymaga chwilowo miejsca na dwie kopie. Przy braku miejsca zapis kończy się błędem `ESP_ERR_NVS_NOT_ENOUGH_SPACE` w połowie, a flash ma kilka MB wolnych. [partitions.csv](runit-esp/partitions.csv)
- [x] **2. Zapis projektu nie jest atomowy.** Kolejność: tag, sekcje, kawałki VM, LINKS, lista startowa `PROJECT`, na końcu usunięcie nieaktualnych rekordów. Jeśli zapis się przerwie, płytka startuje ze starą listą startową, która uruchamia nowe rekordy urządzeń i ustawień oraz program VM sklejony ze starych i nowych kawałków, a potem `VM EXEC normal`. Tag już wskazuje nowy projekt, więc aplikacja nie wykryje rozjazdu. Profil ma ten sam problem: `JSON_ERASE` i `APPEND` zostawiają obcięty plik ze spójnym `info`, a JSON nie jest powiązany z rekordem BOARD. [boardSync.ts](runit-app/src/app/devices/boardSync.ts), [boardProfile.ts](runit-app/src/app/devices/boardProfile.ts)
- [x] **3. Zerwane BLE w trakcie zapisu rekordu blokuje kolejne zapisy do restartu.** Szkic zamyka tylko COMMIT albo ABORT. Aplikacja nigdy nie wysyła ABORT, a firmware nie przerywa szkicu po rozłączeniu, więc każdy następny BEGIN dostaje `ERR_ACTION_BUSY`. [sys_actions.c](runit-esp/components/sys/sys_actions/sys_actions.c) (`draft_open`)

## Ważne

- [x] **4. Brak limitu 4096 B w aplikacji poza programem VM.** Ekrany, urządzenia, ustawienia i BOARD nie są sprawdzane. Przekroczenie wychodzi dopiero jako `ERR_ACTION_TOO_BIG` w środku zapisu.
- [x] **5. Ciche skasowanie partycji.** Przy `NO_FREE_PAGES` albo `NEW_VERSION` `nvs_store_init` kasuje wszystko: tożsamość, profil i projekt. Robi to tylko z `ESP_LOGW`, bez `err_report`. [nvs_store_esp.c](runit-esp/components/core/nvs_store/esp/nvs_store_esp.c) (`flash_init`)
- [x] **6. Ramki w NVS nie są związane z kontraktami firmware.** Po wgraniu firmware ze zmienionymi opkodami stary projekt wykona inne operacje niż zamierzone. Rozwiązanie: zapisać hash kontraktów przy liście startowej i pomijać boot przy niezgodności. To zabezpieczenie, nie kompatybilność wstecz. *(decyzja projektowa)*
- [ ] **7. Zużycie flasha przez retain.** Przy zmianach co minutę retain zapisuje 1 KB co 60 s. Na 6 stronach to ok. 25 tys. cykli rocznie. Większa partycja wydłuża życie proporcjonalnie.
- [ ] **8. Sekrety jawnie w NVS i do odczytu przez BLE.** Hasło Wi‑Fi i dane logowania MQTT w rekordach WIFI i MQTT zwraca `ACTIONS READ` bez parowania. *(decyzja projektowa)*

## Drobne

- [x] `board_id`: ID i nazwa zapisywane dwoma osobnymi `set`, czyli nie atomowo. Teraz jeden blob `[u8 id][nazwa]` pod kluczem `board`.
- [ ] `sys_actions_read` wczytuje cały blob przy każdym fragmencie READ (O(n²); przy 4 KB bez znaczenia).
- [ ] JSON w chunkach po 400 B daje ok. 20% narzutu NVS.

## Co jest dobrze

- API, interfejs i implementacja rozdzielone, z testami na RAM.
- Commit przy każdym `set`: stary blob zostaje, dopóki nowy nie jest cały.
- `stored_equal`: akcje wbudowane nie są przepisywane przy każdym starcie.
- Retain zapisywany tylko przy zmianie, z kontrolą długości przy odczycie.
- CRC i długość weryfikowane przez aplikację.
- `WIFI_STORAGE_RAM`: ESP-IDF nie dubluje poświadczeń w NVS.

## Co zrobiono

- **1.** Partycja `runit` 512 KiB (`partitions.csv`, `CONFIG_SYS_ACTIONS_PARTITION`): rekordy projektu i JSON profilu. W `nvs` zostają PHY, `board_id` i retain. Indeks wpisów NVS w PSRAM (`CONFIG_NVS_ALLOCATE_CACHE_IN_SPIRAM`).
- **2.** Write zapisuje w kolejności `writePlan`: najpierw usuwa listę startową i tag, potem zapisuje rekordy i usuwa nieaktualne, a na końcu zapisuje listę startową i tag. Przerwany Write zostawia płytkę z samym profilem i bez tagu, nigdy z mieszanką dwóch projektów. Rekordy WIFI i MQTT nie są częścią Write i już go nie usuwają (wcześniej `staleRecords` je kasował), więc płytka zostaje osiągalna przez Wi‑Fi. Profil: przerwany JSON aplikacja wykrywa po CRC przy połączeniu i proponuje ponowny zapis.
- **3.** Szkic należy do klienta, który wysłał BEGIN (BLE, UART, Wi‑Fi, TCP). Nowy BEGIN zastępuje porzucony szkic. WRITE i COMMIT klienta, którego szkic zastąpiono, dostają `ERR_ACTION_NO_DRAFT`, więc dwa zapisy nigdy się nie mieszają. `REMOVE_ALL` zamyka szkic. Testy hosta: `sys_actions/host`.
- **4.** Aplikacja sprawdza każdy rekord z `SYS_ACTIONS_MAX_BYTES` (z `limits.json`) przed wysłaniem czegokolwiek. Profil jest sprawdzany przed `JSON_ERASE`.
- **5.** Skasowana partycja daje `ERR_NVS_ERASED {code}` w historii błędów.
- **6.** Każdy rekord jest zapisany z wersją firmware (`SYS_ACTIONS_FIRMWARE_VERSION` w `sys_actions.h`). Wersję podbija się ręcznie przy zmianie, która zmienia znaczenie zapisanej ramki. Rekord innej wersji nie uruchamia się (profil, projekt, WIFI, MQTT, LINKS), a w historii błędów jest `ERR_ACTION_FIRMWARE {id, got, want}`. READ i INFO dalej działają, więc aplikacja widzi tag projektu.

## Zostaje

- **8:** na razie nieistotne (decyzja).
- **7:** 3–4 lata na zmianie co minutę wystarczą (decyzja), retain zostaje w `nvs`.
- Pozostałe drobne bez zmian.
