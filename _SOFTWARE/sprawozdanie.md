# Sprawozdanie — projekt wyświetlacza w runIT

Dokument podsumowuje zakres wykonanych prac nad podsystemem wyświetlacza w projekcie **runIT**, uzasadnia kluczowe decyzje architektoniczne, omawia napotkane problemy techniczne oraz wskazuje sposób uruchomienia rozwiązania w repozytorium `runIT`.

---

## 1. Uruchomienie na sprzęcie — wymagany projekt `runIT` jako submoduł

Opisywane moduły nie stanowią samodzielnego programu — wykorzystują podstawowe mechanizmy systemu **runIT** (m.in. `router`, `sys_device`, `sys_event`, `sys_session`, `sys_actions`, `errors`, `vm_core`, generator deskryptorów `templates/` oraz aplikację `runit-app`).

**Aby uruchomić rozwiązanie na sprzęcie, projekt `runIT` musi być dołączony do repozytorium jako submoduł git**

### Kluczowe komponenty w repozytorium `runIT`

- **Kontrakty i sterowniki sprzętowe:**
  - `runit-esp/components/sys/sys_display_contract/`
  - `runit-esp/components/sys/bus/sys_spi_contract/`
  - `runit-esp/components/devices/chips/device_spi_lcd/`
  - `runit-esp/components/devices/soc/device_esp_spi/`
- **Renderowanie, ekrany i powiązania VM:**
  - `runit-esp/components/sys/sys_render/`
  - `runit-esp/components/sys/sys_screen/`
  - `runit-esp/components/vm/vm_screen_adapter/`
  - `runit-esp/components/vm/vm_blocks/core/show_screen/`
- **Aplikacja (`runit-app`):**
  - `runit-app/src/app/display/`
  - `runit-app/src/app/screens/`

### Kroki uruchomienia w repozytorium `runIT`

Gotowe skrypty znajdują się w repozytorium; nie trzeba wywoływać `idf.py` ręcznie.

1. **Kompilacja, wgranie i monitor firmware (ESP32-S3 / ESP32):**
   - zadania VS Code *runIT: build flash monitor ESP32-S3* oraz *runIT: build flash monitor ESP32 (WROVER)* (przyciski `S3` / `ESP32` na pasku stanu) lub w terminalu `runit-esp/idf.ps1 -Target esp32s3 -Port auto build flash monitor` (`-Target esp32` dla WROVER). Skrypt sam znajduje ESP-IDF v6.1 (Espressif Installation Manager lub `IDF_PATH`).
   - `runit-esp/build.ps1` tylko kompiluje (ESP32-S3) i wypisuje błędy, ostrzeżenia oraz wynik; niczego nie wgrywa.
   - nagłówki z `Kconfig.runit` / `runit.config` generuje sam build (CMake, `runit.cmake`).
2. **Uruchomienie aplikacji desktopowej (katalog `runit-app/`):**
   - `npm run app` (lub zadanie VS Code *runIT: app*) uruchamia serwer Vite i okno Electron, przedtem generując deskryptory (`npm run sync`). `npm run dev` uruchamia tylko stronę w przeglądarce.
   - w aplikacji: konfiguracja magistrali SPI (*Interfaces*) i panelu (*Display*) w widoku projektu, zaprojektowanie ekranów w widoku *Screens*, zapis projektu na płytce.

---

## 2. Podsumowanie wykonanych prac

Zaimplementowano kompletny, warstwowy stos obsługi wyświetlacza — od edytora ekranów w aplikacji i programu maszyny wirtualnej (VM) aż po fizyczny panel LCD podłączony do magistrali SPI:

1. **Warstwa sprzętowa i kontrakty (`sys_display_contract`, `sys_spi_contract`, `device_spi_lcd`, `device_esp_spi`)**
   - Zdefiniowano kontrakt wyświetlacza `DISPLAY` z operacjami zdalnymi (`GEOMETRY`, `BACKLIGHT`, `HEALTH`) oraz lokalnymi (`FLUSH`, `ORIENTATION`).
   - Zdefiniowano kontrakt magistrali `SPI` (`ATTACH`, `DETACH`, `XFER`, `QUEUE`, `QUEUE_BATCH`), który oddziela sterownik panelu od konkretnego kontrolera SPI.
   - Zaimplementowano sterownik `device_spi_lcd` dla wyświetlaczy MIPI DCS (obsługa układów ILI9341 i ST7789, rozszerzalna o kolejne przez tabelę `k_panels`) z optymalizacją okna (`CASET`/`RASET` wysyłane tylko przy zmianie) oraz paczkowaniem transferów (`QUEUE_BATCH` z przełączaniem linii `DC` w `pre_isr`).
   - Zaimplementowano sterownik magistrali `device_esp_spi` dla kontrolerów `SPI2`/`SPI3` (ESP32 i ESP32-S3) oparty o `spi_master` ESP-IDF z obsługą DMA oraz szybką ścieżką dla krótkich komend (≤ 4 B) wysyłanych bez narzutu DMA.

2. **Adapter renderu (`sys_render`) na LVGL 9.3**
   - Odizolowano bibliotekę LVGL wyłącznie do warstwy `lvgl_impl/sys_render_lvgl.c` (za interfejsem `sys_render_driver_t`), a alokację pamięci do `esp_malloc_impl/board_mem_esp.c`.
   - Wdrożono maszynę stanów (`EMPTY → STOPPED → RUNNING / PAUSED`), dedykowane zadanie renderu przypięte na układach dwurdzeniowych do Core 1, rekurencyjny mutex `sys_render_lock`, kontrolę rezerwy puli (`sys_render_pool_check`), podwójne buforowanie w trybie `PARTIAL`, wbudowany ekran diagnostyczny (`TEST_SCREEN`) oraz obsługę zdarzeń urządzenia LCD (`SUSPENDED`, `RESUMED`, `RESET`, `REMOVED`).

3. **Zarządca ekranów i widgetów (`sys_screen`)**
   - Zbudowano statycznie indeksowaną tablicę obiektów po ID (ekrany i widgety we wspólnej przestrzeni ID, bez dynamicznych alokacji poza pulą LVGL).
   - Udostępniono operacje routera `ADD`, `REMOVE`, `SET`, `SHOW`, `SHOWN` oraz obsługę typów (`SCREEN`, `CONTAINER`, `LABEL`, `BAR`, `ARC`, `LED`, `CHART`) i ich właściwości (pozycja, rozmiar, treść, zakres, punkty wykresu, kolory, czcionki, zaokrąglenia i ramki).
   - Zwalnianie slotów oparto wyłącznie na zwrotnym zdarzeniu `LV_EVENT_DELETE` z LVGL, a czyszczenie po resecie renderu na synchronicznym zdarzeniu `RENDER_EV_RESET`.

4. **Adapter programu VM (`vm_screen_adapter` oraz blok `show_screen`)**
   - Połączono zmienne programu VM z właściwościami widgetów przez komendy `BIND` oraz szablony tekstowe `BIND_TEMPLATE` (formaty `NUMBER`, `TIME`, `DURATION`, bez parsowania składni na mikrokontrolerze).
   - Wdrożono dwa tryby aktualizacji: `LATEST` (łączenie zmian, maksymalnie jedno żądanie w locie) oraz `EVERY` (wysyłka przy każdym zapisie zmiennej, np. kolejne punkty wykresu `CHART`), a także przełączanie ekranów z bloku *Show screen* (`SHOW`).
   - Obsłużono sterowanie ekranem zarówno na lokalnej płytce, jak i na innej płytce w sieci sesji, wraz z automatycznym odświeżeniem powiązań po ponownym połączeniu płytki (`SESSION_EV_REACHED`).

5. **Integracja z aplikacją i zapisem startowym (`runit-app`, `sys_actions`)**
   - W aplikacji `runit-app` (widoki *Screens* i *Display*) przygotowano edytor ekranów 1:1, konfigurację wyświetlacza i obrotu, podgląd aktywnego ekranu na żywo (watch `ON_CHANGE` na `SHOWN`) oraz zapis sekwencji startowej w rekordzie `SYS_ACTIONS_ID_SCREENS`.

---

## 3. Uzasadnienie kluczowych decyzji architektonicznych

- **Wykorzystanie routera komend zamiast systemu eventów (`vm_screen_adapter → sys_screen`):**
  zamiast budować osobny mechanizm zdarzeń i dedykowany wątek odbierający, adapter wysyła standardowe ramki `SCREEN_OP_SET` i `SCREEN_OP_SHOW` przez istniejący router (`router_inject` lokalnie, `sys_session_request` dla innej płytki). Zapewnia to jedną, spójną ścieżkę dla ekranu lokalnego i zdalnego, oszczędza pamięć stosu (brak osobnego tasku/kolejki) oraz daje potwierdzenie wykonania (`on_answer`), które naturalnie reguluje tempo wysyłki.
- **Bezpośredni callback z ISR + semafor dla `FLUSH`:**
  zakończenie transferu DMA sygnalizowane jest bezpośrednio callbackiem `done` z przerwania SPI, który oddaje semafor binarny w `sys_render`. Unika to opóźnień i narzutu kolejkowania przez `sys_event` na krytycznej ścieżce odświeżania obrazu.
- **Separacja warstw przez kontrakty `DISPLAY` i `SPI`:**
  `sys_render` zna wyłącznie kontrakt `DISPLAY` (nie zna modelu LCD ani magistrali), a `device_spi_lcd` zna wyłącznie kontrakt `SPI` (nie zna ESP-IDF). Ułatwia to dodawanie kolejnych paneli oraz uruchamianie testów jednostkowych na hoście z symulowanym sprzętem.
- **Minimalny, jednolity interfejs `sys_screen` (`ADD`, `REMOVE`, `SET`, `SHOW`, `SHOWN`):**
  ekran traktowany jest jak zwykły obiekt bez rodzica (jedna komenda `ADD` zamiast osobnego `NEW`), pozycja i rozmiar to 4 niezależne właściwości skalarne (`X`, `Y`, `WIDTH`, `HEIGHT`) bezpośrednio wiązalne ze zmiennymi VM, a proste kształty (prostokąt, zaokrąglenia, koło) realizuje `CONTAINER` z `RADIUS` i `BORDER_WIDTH`.
- **Statyczne tablice i wykrywanie zmian bez kopiowania danych:**
  `sys_screen` i `vm_screen_adapter` nie alokują pamięci dynamicznie (wszystkie obiekty graficzne żyją w kontrolowanej puli LVGL). Wykrywanie zmian opiera się na oknie zmian VM (`s_unseen_pass`) i znaczniku `every_write`, dzięki czemu pojedynczy wpis powiązania zajmuje tylko 8 B i nie wymaga przechowywania kopii poprzednich wartości.
- **Ścisła izolacja LVGL (`lvgl_impl/`):**
  nagłówki `lvgl.h` są używane wyłącznie w plikach `lvgl_impl/`, co pozwala kompilować i testować logikę `sys_screen` i `vm_screen_adapter` natywnie na PC bez zależności od LVGL i ESP-IDF.

---

## 4. Napotkane problemy i ich rozwiązania

### 4.1. Brak wsparcia PSRAM z DMA oraz wymagania linii cache
- **Problem:** klasyczny ESP32 w ogóle nie obsługuje transferów SPI DMA z zewnętrznej pamięci PSRAM. Ponadto w ESP-IDF alokator `heap_caps` nie oznacza obszarów PSRAM flagą `MALLOC_CAP_DMA` — nawet na ESP32-S3, gdzie GDMA potrafi czytać PSRAM przez cache, wymagane jest wyrównanie adresu i rozmiaru bufora do linii cache (64 B). Jednocześnie programowy render LVGL do zewnętrznego PSRAM jest wolniejszy niż do wewnętrznego SRAM.
- **Rozwiązanie:** w `board_mem_esp.c` i `sys_render.c` rozdzielono strategię alokacji:
  - **Bufory rysowania (1–2 szt., tryb `PARTIAL`)** są alokowane w pierwszej kolejności w **wewnętrznym RAM z DMA**, z zapasową ścieżką do wyrównanego do 64 B PSRAM wyłącznie na układach, które to obsługują (ESP32-S3; na klasycznym ESP32 ta kombinacja jest odrzucana).
  - **Pula obiektów i stylów LVGL** trafia w pierwszej kolejności do **PSRAM** (z zapasem w wewnętrznym RAM) i podlega kontroli rezerwy wolnej pamięci (`sys_render_pool_check`).

### 4.2. Nadmiarowość eventów i własnych kolejek
- **Problem:** przesyłanie aktualizacji widgetów oraz sygnału końca `FLUSH` przez system zdarzeń (`sys_event`) lub dodatkowe kolejki wprowadzałoby zbędny narzut pamięciowy (kolejny task i stos), opóźnienia oraz brak obsługi adresowania między płytkami i potwierdzeń odbioru.
- **Rozwiązanie:**
  - dla komunikacji `vm_screen_adapter → sys_screen` **wystarczyło wykorzystać istniejący router komend** (`router_inject` / `sys_session_request`),
  - dla sygnalizacji zakończenia transferu `FLUSH` użyto bezpośrednio callbacku `done` z ISR i semafora binarnego w `sys_render`,
  - dla podglądu aktywnego ekranu w aplikacji zamiast osobnego zdarzenia wykorzystano odczyt `SHOWN` z istniejącym mechanizmem watch (`ON_CHANGE`).

### 4.3. Współbieżność i odciążenie wątku VM oraz SPI
- **Problem:** współdzielenie rdzenia z przerwaniami BLE/SPI powodowałoby zakłócenia płynności rysowania, a oczekiwanie wątku VM na odpowiedź z wyświetlacza blokowałoby pętlę sterowania.
- **Rozwiązanie:** zadanie renderu przypięto do Core 1 (na układach dwurdzeniowych), wszystkie operacje na LVGL z innych wątków zabezpieczono przez `sys_render_lock`, a w `vm_screen_adapter` wprowadzono limit żądań w locie (`CONFIG_VM_SCREEN_CALLS_MAX`) bez blokowania wątku VM. Po stronie SPI krótkie komendy (≤ 4 B) omijają DMA (rejestr TX), a `CASET`/`RASET` są pomijane przy niezmienionym oknie.

### 4.4. Zużycie pamięci RAM i flash
- **Problem:** już sam stos BLE zajmuje dużo pamięci flash, a całość zużywa znaczną ilość pamięci RAM. Część zużycia wynika z bufora wyświetlacza, który musi leżeć w wewnętrznym RAM — PSRAM nie jest dostępny dla transferów SPI (por. 4.1).
- **Stan:** część zużycia można jeszcze zoptymalizować, a część jest kosztem stałym (bufor wyświetlacza, stos BLE).

---

## 5. Wnioski z przyjętego projektu

- **Rozdzielenie warstwy sprzętowej od logicznej w sterownikach (np. SPI i I2C)** pozwoliło zrobić z nich zwykłe urządzenia, co ujednolica cały system: magistrala jest opisana i obsługiwana tak samo jak każde inne urządzenie.
- **Wyciągnięcie biblioteki LVGL za interfejs** (`sys_render_driver_t`) rozłączyło logikę renderu od samej biblioteki. To samo rozwiązanie zastosowano przy tworzeniu obiektów LVGL (ekranów i widgetów).
- **Rezygnacja z własnej kolejki zdarzeń między wyświetlaczem a VM na rzecz routera** ujednoliciła interfejs i logikę oraz umożliwiła łatwą realizację zdalnego wyświetlacza.
- **Izolacja komponentów:** integracja wszystkich modułów z systemem runIT nie wymagała zmian w innych modułach (prawie żadnych).
- **Ujednolicony kontrakt** sprawia, że w aplikacji duża część opcji jest generowana automatycznie (np. odwołania `#ref`).

---

## 6. Co działa zaskakująco dobrze

- Edycja ekranu na żywo jest płynna, a elementy aktualizują się na wyświetlaczu odpowiednio szybko.
- Sterownik SPI nie jest przeznaczony tylko dla ekranu — jako urządzenie może zostać użyty także do innych celów.
