# Moduł: sys_mqtt_provider

Projekt techniczny modułu mediacyjnego integrującego komunikację sieciową Wi-Fi (`sys_wifi.h`) i MQTT (`sys_mqtt_client.h`) z rejestrem dostawców danych (`sys_data_provider_driver.h`) w systemie RunIT.

---

## 1. Cel i zakres

Moduł `sys_mqtt_provider` pełni jednocześnie trzy role architektoniczne:
1. **Mediator (wzorzec Mediatora, slajdy 81-86):** koordynuje współdziałanie niezależnych modułów `sys_wifi` oraz `sys_mqtt_client`, które nic o sobie nie wiedzą. Wstrzykuje adapter `sys_wifi_send` / `sys_wifi_receive` do interfejsu `sys_mqtt_transport_ops_t`, zarządza otwieraniem gniazda TCP (`sys_wifi_socket_open`) przed wywołaniem `sys_mqtt_client_connect()` oraz realizuje automatyczne ponawianie połączenia (*reconnect*).
2. **Obserwator (wzorzec Obserwatora, slajdy 87-91):** rejestruje się w `sys_mqtt_client` jako odbiorca wszystkich zdarzeń protokołu (`message_cb`, `subscribe_cb`, `publish_cb`, `unsubscribe_cb`), odbierając przychodzące wiadomości `PUBLISH` oraz potwierdzenia `SUBACK`/`PUBACK`/`UNSUBACK`.
3. **Sterownik dla `sys_data_provider` (`sys_data_provider_driver.h`):** udostępnia do 10 statycznie alokowanych kanałów MQTT jako providery RunIT (1-bajtowy identyfikator `uint8_t id`, `link = SYS_DATA_PROVIDER_LINK_MQTT (3)`, flagi stanu w polu `state`: `SYS_DATA_PROVIDER_STATE_FRAMED`, `SYS_DATA_PROVIDER_STATE_UP`, opcjonalnie `SYS_DATA_PROVIDER_STATE_NO_RX`).

### Główne założenia funkcjonalne:
- Statycznie alokowane pule `providers[10]` i `drivers[10]` (`CONFIG_SYS_MQTT_PROVIDERS_MAX = 10u`) oraz **wspólna para buforów kołowych** (`s_mgr.tx_rb` i `s_mgr.urgent_rb`) tworzonych raz w `sys_mqtt_provider_init()` przez `xRingbufferCreate()` — **zero dynamicznej alokacji pamięci w `create()` i `destroy()`** (zgodność z Regułą 3 *The Power of Ten* nawet przy tworzeniu providerów w trakcie działania systemu).
- Powiązanie każdego providera (`uint8_t id`, dowolna wartość `0..255`) z parą tematów: `pub_topic` (TX) oraz `sub_topic` (RX), każdy do `64` bajtów (`SYS_MQTT_PROVIDER_TOPIC_MAX`). Pusty `pub_topic` oznacza brak wysyłki, a pusty `sub_topic` oznacza brak odbioru (`SYS_DATA_PROVIDER_STATE_NO_RX`).
- Maksymalna długość pojedynczej ramki wynosi ściśle `512` bajtów (`CMD_FRAME_MAX` / `SYS_MQTT_MAX_MSG_SIZE`).
- Bezpieczna współbieżność ścieżki nadawczej `sys_mqtt_tx_f`: obsługa jednoczesnych wywołań z wielu wątków oraz flag `SYS_DATA_PROVIDER_SEND_URGENT` i `SYS_DATA_PROVIDER_SEND_NOWAIT` z użyciem wspólnych kolejek `urgent_rb` / `tx_rb` (każdy wpis ma 1-bajtowy prefiks `provider_id`).
- Odbiór w callbacku MQTT (`on_message`): wyszukanie pasującego providera po `sub_topic` i przekazanie ramki przez `sys_data_provider_deliver()`; wiadomości na niezarejestrowany temat są bezpiecznie odrzucane.
- Temat kończący się na `/+` jest filtrem jednego poziomu: `sub_topic` przyjmuje ramki z dowolnego tematu o tym przedrostku i zapamiętuje ostatni poziom jako rozmówcę (`peer`) providera; `pub_topic` zakończony `/+` wysyła na temat rozmówcy (bez rozmówcy nic nie jest wysyłane). Tak sesja płytki odpowiada każdej aplikacji na jej własnym temacie.
- Identyfikator klienta MQTT to nazwa płytki (`board_name()`), ustawiana przy każdym łączeniu; konfiguracja brokera (komenda CONFIG routera) niesie host, port, nazwę użytkownika, hasło (odczyt zwraca je puste) i keep-alive. Tematy płytki składa `runit` przy starcie z jej adresu (tematy sesji, logów, telemetrii i mostu).
- Usuwanie providera: najpierw wyrejestrowanie przez `sys_data_provider_remove(id)` (które weryfikuje brak aktywnego użycia i wywołuje `p->destroy(p)`), a dopiero potem zwolnienie slotu w module.
- Zarządzanie tematami w trakcie działania systemu przez C API oraz handlery komend routera RunIT (`cmd_f`): `change_topic_pub`, `change_topic_sub`, `get_topic_pub`, `get_topic_sub`.

---

## 2. Architektura

### A. Komponenty, zależności i przepływ danych

```mermaid
graph TD
    subgraph "Warstwa Danych i Aplikacji RunIT"
        CONN["sys_data_connector / router<br>(Strumienie, Komendy cmd_f)"]
        REG["sys_data_provider<br>(Rejestr I/O: uint8_t id, state: UP)"]
    end

    subgraph "Warstwa Mediacji i Obserwatora (sys_mqtt_provider)"
        MED["sys_mqtt_provider<br><b>(Mediator, Observer & Driver)</b>"]
        RB_TX["Wspólne statyczne urgent_rb / tx_rb<br>(Kolejkowanie FIFO: [1B id][payload])"]
        TASK["mqtt_worker_task<br>(Wątek roboczy RTOS)"]
    end

    subgraph "Niezależne Moduły Komunikacyjne"
        MQTT["sys_mqtt_client<br>(Protokół MQTT 3.1.1, err_h)"]
        CODEC["sys_mqtt_codec<br>(Bezstanowy koder/dekoder)"]
        OPS["sys_mqtt_transport_ops_t<br>(Virtual API: send / receive)"]
        WIFI["sys_wifi<br>(Hardware Adapter Wi-Fi + TCP, err_h)"]
    end

    CONN -->|sys_data_provider_send| REG
    REG -->|p->send = sys_mqtt_tx_f| MED
    MED -->|xRingbufferSendAcquire/Complete| RB_TX
    TASK -->|xRingbufferReceive| RB_TX
    TASK -->|sys_mqtt_client_publish| MQTT
    TASK -->|sys_mqtt_client_yield| MQTT
    TASK -->|sys_wifi_connect / socket_open| WIFI

    MED -->|sys_data_provider_add / remove / set_up| REG

    MQTT --> CODEC
    MQTT -->|send / receive| OPS
    OPS -->|sys_wifi_send / sys_wifi_receive| WIFI

    MQTT -.->|Callbacks: on_message, on_sub/pub/unsub| MED
    MED -.->|sys_data_provider_deliver| REG
    REG -.->|rx hook| CONN
```

### B. Hierarchia plików i zależności
- `sys_mqtt_provider.h` / `sys_mqtt_provider.c`: Publiczny interfejs Mediatora/Drivera, statyczne pule `providers[10]` i `drivers[10]`, wspólne statyczne ringbuffery `tx_rb` i `urgent_rb`, adapter `sys_mqtt_transport_ops_t`, wątek `mqtt_worker_task`, obsługa wszystkich callbacków Obserwatora oraz handlery `cmd_f`.
- `sys_mqtt_client.h` / `sys_mqtt_client.c`: Niezależny klient MQTT 3.1.1 (`err_h` z `ERR_MOD_MQTT`, brak zależności od `sys_wifi` i `sys_data_provider`).
- `sys_mqtt_codec.h` / `sys_mqtt_codec.c`: Bezstanowy koder/dekoder ramek MQTT 3.1.1.
- `sys_wifi.h` / `sys_wifi.c`: Niezależny adapter Wi-Fi i gniazda TCP (`err_h` z `ERR_MOD_SYS_WIFI` dla operacji sterujących oraz `int` dla `sys_wifi_send`/`sys_wifi_receive`).
- `errors/sys_mqtt_errors.h` / `.c`: Błędy `ERR_MOD_MQTT` (20u), w tym `ERR_MQTT_PROVIDER_FULL`, `ERR_MQTT_PROVIDER_EXISTS`, `ERR_MQTT_TOPIC_TOO_LONG`.
- `errors/sys_wifi_errors.h` / `.c`: Błędy `ERR_MOD_SYS_WIFI` (26u).

---

## 3. Interfejs publiczny i struktury danych

### A. Typy i struktury danych

```c
#define CONFIG_SYS_MQTT_PROVIDERS_MAX  10u
#define SYS_MQTT_PROVIDER_TOPIC_MAX    64u
#define SYS_MQTT_PROVIDER_HOST_MAX     64u
#define CONFIG_SYS_MQTT_TX_RB_SIZE     4096u
#define CONFIG_SYS_MQTT_URGENT_RB_SIZE 1024u

typedef struct {
    char pub_topic[SYS_MQTT_PROVIDER_TOPIC_MAX]; /* Temat publikacji TX ("" = brak wysyłki) */
    char sub_topic[SYS_MQTT_PROVIDER_TOPIC_MAX]; /* Temat subskrypcji RX ("" = brak odbioru) */
    bool in_use;                                 /* Czy slot w puli jest zajęty */
} sys_mqtt_provider_driver_t;

typedef struct {
    sys_wifi_t *wifi;
    sys_mqtt_client_t *mqtt;
    char broker_host[SYS_MQTT_PROVIDER_HOST_MAX];
    uint16_t broker_port;
    sys_data_provider_t providers[CONFIG_SYS_MQTT_PROVIDERS_MAX];
    sys_mqtt_provider_driver_t drivers[CONFIG_SYS_MQTT_PROVIDERS_MAX];

    /* Wspólna para buforów kołowych tworzona raz w init() (zero malloc w create/destroy) */
    RingbufHandle_t tx_rb;
    RingbufHandle_t urgent_rb;

    SemaphoreHandle_t mutex;  /* Chroni tablicę slotów i tematy */
    TaskHandle_t worker_task; /* Wątek roboczy mqtt_worker_task */
    bool is_online;           /* Czy sesja Wi-Fi + TCP + MQTT jest aktywna */
} sys_mqtt_provider_manager_t;
```

Format pojedynczego wpisu we wspólnym buforze kołowym (`RINGBUF_TYPE_NOSPLIT`):
```text
[ bajt 0: uint8_t provider_id ] [ bajty 1..len: uint8_t payload[len] (max 512 B) ]
```

Kontrakt struktury `sys_data_provider_t` z `sys_data_provider_driver.h`:
```c
struct sys_data_provider {
    MUST_USE err_h (*send)(sys_data_provider_t *self, const uint8_t *data, uint32_t len, uint8_t flags);
    void (*destroy)(sys_data_provider_t *self);
    void *driver;               /* Wskaźnik na &s_mgr.drivers[slot] */
    sys_data_provider_rx_f rx;  /* Zarządzane przez rejestr (sys_data_provider_open) */
    void *ctx;
    uint8_t id;                 /* 1-bajtowy identyfikator providera (0..255) */
    uint8_t link;               /* SYS_DATA_PROVIDER_LINK_MQTT (3) */
    uint8_t state;              /* FRAMED, UP, NO_RX (ustawiane przez driver), OPEN (rejestr) */
    uint8_t busy;               /* Licznik aktywnych wywołań send (rejestr) */
};
```

### B. Deklaracje funkcji i kontrakty operacyjne

#### 1. Inicjalizacja, cykl życia i krok Mediatora
```c
MUST_USE err_h sys_mqtt_provider_init(sys_wifi_t *wifi, sys_mqtt_client_t *mqtt,
                                      const char *broker_host, uint16_t broker_port);
MUST_USE err_h sys_mqtt_provider_deinit(void);
const sys_mqtt_transport_ops_t *sys_mqtt_provider_get_transport_ops(void);
void sys_mqtt_provider_step(void);
```
- **`get_transport_ops`:** zwraca statyczną tabelę operacji `s_wifi_transport_ops` delegującą `.send` / `.receive` do `sys_wifi_send` / `sys_wifi_receive` (do wstrzyknięcia w `sys_mqtt_client_init()`).
- **`step`:** pojedyncza iteracja logiki wątku roboczego `mqtt_worker_task` (udostępniona także dla deterministycznych testów jednostkowych w `test_host/`).
- **Warunki wstępne (`init`):** `wifi != NULL`, `mqtt != NULL`, `broker_host != NULL` (niepusty, `< SYS_MQTT_PROVIDER_HOST_MAX`), `broker_port != 0`. Oba moduły (`wifi`, `mqtt`) są już zainicjalizowane swoimi funkcjami `*_init()`.
- **Działanie (`init`):**
  1. Zeruje `s_mgr`, zapisuje `wifi`, `mqtt`, `broker_host`, `broker_port` i tworzy `s_mgr.mutex`.
  2. Tworzy wspólną parę ringbufferów: `s_mgr.tx_rb = xRingbufferCreate(CONFIG_SYS_MQTT_TX_RB_SIZE, RINGBUF_TYPE_NOSPLIT)` oraz `s_mgr.urgent_rb = xRingbufferCreate(CONFIG_SYS_MQTT_URGENT_RB_SIZE, RINGBUF_TYPE_NOSPLIT)` (przy błędzie `ERR_MQTT_NO_MEM` i sprzątanie już utworzonych zasobów).
  3. Wstrzykuje adapter transportu Wi-Fi (`sys_wifi_send`, `sys_wifi_receive`) przez `ERR_TRY(sys_mqtt_client_set_transport(mqtt, &s_wifi_transport_ops, wifi))`.
  4. Rejestruje wszystkie cztery callbacki Obserwatora w `mqtt`:
     - `ERR_TRY(sys_mqtt_client_set_message_callback(mqtt, sys_mqtt_provider_on_message, &s_mgr))`
     - `ERR_TRY(sys_mqtt_client_set_subscribe_callback(mqtt, sys_mqtt_provider_on_subscribe))`
     - `ERR_TRY(sys_mqtt_client_set_publish_callback(mqtt, sys_mqtt_provider_on_publish))`
     - `ERR_TRY(sys_mqtt_client_set_unsubscribe_callback(mqtt, sys_mqtt_provider_on_unsubscribe))`
  5. Tworzy zadanie FreeRTOS `mqtt_worker_task`.
- **Działanie (`deinit`):** idempotentne i bezpieczne przy wywołaniu przed `init()` lub po ponownym `deinit()` (sprawdza uchwyty != `NULL` i pomija `disconnect`/`socket_close` gdy `mqtt`/`wifi == NULL`). Zatrzymuje wątek roboczy, rozłącza sesję MQTT (`sys_mqtt_client_disconnect`), zamyka gniazdo (`sys_wifi_socket_close`), wyrejestrowuje aktywne providery przez `sys_data_provider_remove()`, usuwa uchwyty `tx_rb` i `urgent_rb` (`vRingbufferDelete`) oraz zwalnia `s_mgr.mutex` i zeruje `s_mgr`.

#### 2. Tworzenie i usuwanie providera (zero alokacji dynamicznej)
```c
MUST_USE err_h sys_mqtt_provider_create(const char *pub_topic, const char *sub_topic, uint8_t id);
MUST_USE err_h sys_mqtt_provider_destroy(uint8_t id);
```
- **Działanie (`create`):**
  1. Weryfikuje inicjalizację modułu (`s_mgr.mutex != NULL`, inaczej `ERR_MQTT_BAD_ARG`) oraz waliduje argumenty: `pub_topic != NULL` i `sub_topic != NULL` (`ERR_MQTT_BAD_ARG`; brak tematu oznacza się pustym napisem `""`), przynajmniej jeden temat niepusty (`ERR_MQTT_BAD_ARG`), oba `< SYS_MQTT_PROVIDER_TOPIC_MAX` (`ERR_MQTT_TOPIC_TOO_LONG`), dozwolone każde `uint8_t id` z zakresu `0..255`.
  2. Pod `s_mgr.mutex` sprawdza unikalność `id` (`ERR_MQTT_PROVIDER_EXISTS`) i szuka wolnego slotu (`ERR_MQTT_PROVIDER_FULL`).
  3. Wypełnia `drivers[slot]` (tematy, `in_use = true`) oraz `providers[slot]`:
     - `p->send = sys_mqtt_tx_f;`
     - `p->destroy = sys_mqtt_provider_driver_destroy;` (funkcja `void`, wywoływana wyłącznie przez `sys_data_provider_remove()`)
     - `p->driver = &s_mgr.drivers[slot];`
     - `p->id = id;`
     - `p->link = SYS_DATA_PROVIDER_LINK_MQTT;`
     - `p->state = SYS_DATA_PROVIDER_STATE_FRAMED | (sub_empty ? SYS_DATA_PROVIDER_STATE_NO_RX : 0) | (s_mgr.is_online ? SYS_DATA_PROVIDER_STATE_UP : 0);`
  4. Jeśli `sub_topic` jest niepusty i sesja jest aktywna (`s_mgr.is_online`), wysyła subskrypcję: `sys_mqtt_client_subscribe(s_mgr.mqtt, sub_topic, sys_mqtt_provider_on_message, &s_mgr, NULL)`.
  5. Na samym końcu rejestruje provider w rejestrze RunIT: `ERR_TRY(sys_data_provider_add(p))` (przy błędzie oznacza slot jako wolny).
- **Działanie (`destroy`):**
  1. Wywołuje **`ERR_TRY(sys_data_provider_remove(id))`** (rejestr sprawdza `OPEN`, `busy`, `SYSTEM`; w razie aktywnego użycia zwraca `ERR_PROV_IN_USE` / `ERR_PROV_SYSTEM`).
  2. Po zaakceptowaniu rejestr sam wywołuje `p->destroy(p)` (`sys_mqtt_provider_driver_destroy`), który wysyła `sys_mqtt_client_unsubscribe()` (jeśli `sub_topic` niepusty i sesja online) oraz oznacza `drv->in_use = false`. Ewentualne zaległe ramki tego `id` we wspólnym buforze zostaną bezpiecznie porzucone przez worker.

#### 3. Ścieżka nadawcza sterownika (TX)
```c
MUST_USE err_h sys_mqtt_tx_f(sys_data_provider_t *self, const uint8_t *data,
                             uint32_t len, uint8_t flags);
```
- **Współbieżność:** funkcja może być wywoływana równocześnie z wielu wątków (w tym z flagą `SYS_DATA_PROVIDER_SEND_NOWAIT` z wątku RX innego lub własnego sterownika). **Nie zajmuje `s_mgr.mutex`** przy wrzucaniu do wspólnej kolejki, polegając na wbudowanej synchronizacji `xRingbufferSendAcquire()` / `xRingbufferSendComplete()`, dzięki czemu wywołanie `send(..., NOWAIT)` z wnętrza `on_message` / `deliver` nie powoduje zakleszczenia.
- **Działanie:**
  1. Waliduje inicjalizację modułu (`s_mgr.tx_rb != NULL && s_mgr.urgent_rb != NULL` -> inaczej `ERR_MQTT_BAD_ARG`), `self != NULL`, `self->driver != NULL`, `data != NULL`, `len > 0` (każde z powyższych -> `ERR_MQTT_BAD_ARG`) oraz `len <= SYS_MQTT_MAX_MSG_SIZE` (inaczej `ERR_PROV_TOO_LONG`).
  2. Jeśli `drv->pub_topic[0] == '\0'` (provider tylko do odbioru), ignoruje wysyłkę i zwraca `NULL`.
  3. Wybiera wspólny bufor: `s_mgr.urgent_rb` dla `flags & SYS_DATA_PROVIDER_SEND_URGENT`, inaczej `s_mgr.tx_rb`.
  4. Wybiera timeout: `0` dla `flags & SYS_DATA_PROVIDER_SEND_NOWAIT`, inaczej ograniczony timeout (np. `pdMS_TO_TICKS(100)`).
  5. Rezerwuje `1 + len` bajtów przez `xRingbufferSendAcquire(rb, &slot_ptr, 1u + len, wait_ticks)`. Przy braku miejsca zwraca `ERR_PROV_BUSY`.
  6. Zapisuje `slot_ptr[0] = self->id`, kopiuje `memcpy(slot_ptr + 1, data, len)` i zatwierdza przez `xRingbufferSendComplete(rb, slot_ptr)`.
  7. Wybudza wątek roboczy przez `xTaskNotifyGive(s_mgr.worker_task)` i zwraca `NULL`.

#### 4. Callbacki Obserwatora MQTT (RX i potwierdzenia)
```c
void sys_mqtt_provider_on_message(void *ctx, const char *topic,
                                  const uint8_t *payload, size_t payload_len);
void sys_mqtt_provider_on_subscribe(sys_mqtt_client_t *client, uint16_t msg_id,
                                    uint8_t return_code, void *user_ctx);
void sys_mqtt_provider_on_publish(sys_mqtt_client_t *client, uint16_t msg_id,
                                  void *user_ctx);
void sys_mqtt_provider_on_unsubscribe(sys_mqtt_client_t *client, uint16_t msg_id,
                                      void *user_ctx);
```
- **`on_message`:** ignoruje wywołanie przed `init()` / po `deinit()` (`s_mgr.mutex == NULL`) oraz gdy `topic == NULL`, `payload == NULL` lub `payload_len == 0`. Pod krótką blokadą `s_mgr.mutex` wyszukuje w `drivers[]` aktywny slot o niepustym `sub_topic` (`drv->sub_topic[0] != '\0'`) równym `topic`, zapamiętuje wskaźnik `&s_mgr.providers[i]`, **zwalnia `s_mgr.mutex`** i wywołuje `sys_data_provider_deliver(p, payload, (uint32_t)payload_len)`. Jeśli żaden provider nie pasuje, dane są bezpiecznie ignorowane.
- **`on_subscribe` / `on_publish` / `on_unsubscribe`:** bezpiecznie akceptują argumenty `NULL` (również przed `init()`), logują potwierdzenia protokołu (`SUBACK`, `PUBACK`, `UNSUBACK`) oraz ewentualną odmowę `SUBACK (0x80)`.

#### 5. Zarządzanie stanem kanałów (`UP` / `DOWN`) i tematami (C API)
- `void sys_mqtt_provider_set_connection_state(bool online);` — bezpieczne no-op przed `init()` / po `deinit()` (`s_mgr.mutex == NULL`); w przeciwnym razie pod `s_mgr.mutex` aktualizuje `s_mgr.is_online` i zbiera wskaźniki aktywnych `providers[i]`, **zwalnia `s_mgr.mutex`**, a następnie dla każdego zebranego providera wywołuje `sys_data_provider_set_up(p, online)` (dzięki czemu powiadomienie `on_rx(..., NULL, 1/0)` działa poza muteksem mediatora).
- `bool sys_mqtt_provider_is_online(void);` — zwraca aktualny stan `s_mgr.is_online` (czy sesja Wi-Fi + TCP + MQTT jest aktywna).
- C API tematów (chronione `s_mgr.mutex`, `ERR_MQTT_BAD_ARG` przed `init()` / po `deinit()`, dla `NULL`, `max_len == 0` lub próby wyzerowania obu tematów naraz; walidacja `< SYS_MQTT_PROVIDER_TOPIC_MAX`):
  - `MUST_USE err_h sys_mqtt_provider_change_topic_pub(uint8_t id, const char *topic);`
  - `MUST_USE err_h sys_mqtt_provider_change_topic_sub(uint8_t id, const char *topic);` (no-op gdy temat bez zmian; w stanie `online` wysyła `unsubscribe` starego niepustego tematu i `subscribe` nowego niepustego tematu; w `offline` aktualizuje tylko temat lokalnie; aktualizuje bit `SYS_DATA_PROVIDER_STATE_NO_RX`)
  - `MUST_USE err_h sys_mqtt_provider_get_topic_pub(uint8_t id, char *buf, size_t max_len);` (`ERR_MQTT_BUFFER_FULL` gdy `max_len < strlen(topic) + 1`)
  - `MUST_USE err_h sys_mqtt_provider_get_topic_sub(uint8_t id, char *buf, size_t max_len);` (`ERR_MQTT_BUFFER_FULL` gdy `max_len < strlen(topic) + 1`)
- Handlery komend routera RunIT (`MUST_USE err_h (*cmd_f)(void *ctx, cmd_in_t in, cmd_out_t *out)`):
  - `sys_mqtt_provider_cmd_change_topic_pub`
  - `sys_mqtt_provider_cmd_change_topic_sub`
  - `sys_mqtt_provider_cmd_get_topic_pub`
  - `sys_mqtt_provider_cmd_get_topic_sub`

---

## 4. Zasoby i ograniczenia

1. **Pamięć (RAM):**
   - **Zero dynamicznej alokacji po inicjalizacji (Reguła 3 *The Power of Ten*):** tablice `providers[10]` i `drivers[10]` są statyczne w `.bss`, a wspólne bufory `tx_rb` (`4096 B`) i `urgent_rb` (`1024 B`, ~5 KB łącznie) powstają jednorazowo podczas `sys_mqtt_provider_init()`. Tworzenie i usuwanie providerów w trakcie działania systemu nie wywołuje `malloc()` ani `pvPortMalloc()`.
   - Limit ramki: `SYS_MQTT_MAX_MSG_SIZE` (`CMD_FRAME_MAX`), zgodny z buforem `SYS_MQTT_CLIENT_BUFFER_SIZE` w `sys_mqtt_client`.
2. **Zadanie FreeRTOS (`mqtt_worker_task`):**
   - Jeden wątek roboczy obsługujący wspólne kolejki TX i `sys_mqtt_client_yield()` (brak potrzeby blokowania `rx_buffer` klienta muteksem).
   - Stos: `4096 B`, priorytet `3` (poniżej `sys_data_connector`, powyżej `IDLE`).
3. **Współbieżność (Thread Safety i brak deadlocków):**
   - `s_mgr.mutex` chroni wyłącznie operacje na tabeli slotów i zmianę tematów.
   - `sys_mqtt_tx_f()` nie pobiera `s_mgr.mutex` (operuje bezpośrednio na thread-safe `RingbufHandle_t`), a `on_message` zwalnia `s_mgr.mutex` przed wywołaniem `sys_data_provider_deliver()`.

---

## 5. Zachowanie

### A. Maszyna stanów połączenia Mediatora

Wewnętrzna struktura maszyny stanów (prywatna w `sys_mqtt_provider.c`, nieudostępniana w publicznym `.h`):

```c
typedef enum {
    SYS_MQTT_PROV_STATE_OFFLINE = 0,
    SYS_MQTT_PROV_STATE_CONNECTING_WIFI,
    SYS_MQTT_PROV_STATE_CONNECTING_TCP,
    SYS_MQTT_PROV_STATE_CONNECTING_MQTT,
    SYS_MQTT_PROV_STATE_ONLINE,
    SYS_MQTT_PROV_STATE_RECONNECTING
} sys_mqtt_prov_conn_state_t;

typedef struct {
    sys_mqtt_prov_conn_state_t state; /* Bieżący stan połączenia Mediatora */
    uint64_t reconnect_ready_ms;      /* Czas (board_time_uptime_ms), po którym można ponowić próbę */
} sys_mqtt_prov_fsm_t;
```

```mermaid
stateDiagram-v2
    [*] --> STATE_OFFLINE : sys_mqtt_provider_init()
    STATE_OFFLINE --> STATE_CONNECTING_WIFI : sys_wifi_connect()
    STATE_CONNECTING_WIFI --> STATE_CONNECTING_TCP : Wi-Fi połączone (IP uzyskane)
    STATE_CONNECTING_WIFI --> STATE_OFFLINE : Błąd Wi-Fi / Timeout

    STATE_CONNECTING_TCP --> STATE_CONNECTING_MQTT : sys_wifi_socket_open(host, port) -> sys_mqtt_client_connect()
    STATE_CONNECTING_TCP --> STATE_RECONNECTING : ERR_WIFI_SOCKET / Timeout

    STATE_CONNECTING_MQTT --> STATE_ONLINE : yield() -> stan MQTT == CONNECTED (CONNACK 0x00)
    STATE_CONNECTING_MQTT --> STATE_RECONNECTING : ERR_MQTT_CONNECT_FAIL / ERR_MQTT_TIMEOUT

    STATE_ONLINE --> STATE_ONLINE : Opróżnianie urgent_rb/tx_rb + yield()
    STATE_ONLINE --> STATE_RECONNECTING : ERR_MQTT_TRANSPORT / ERR_MQTT_TIMEOUT / utrata Wi-Fi

    STATE_RECONNECTING --> STATE_OFFLINE : set_connection_state(false), socket_close(), backoff
```

### B. Przepływ przy przejściu do `STATE_ONLINE` i przy `STATE_RECONNECTING`
- **Wejście w `STATE_ONLINE`:**
  1. Dla każdego aktywnego slotu z niepustym `sub_topic` mediator ponawia subskrypcję przez `sys_mqtt_client_subscribe()`.
  2. Wywołuje `sys_mqtt_provider_set_connection_state(true)` -> `sys_data_provider_set_up(&providers[i], true)` (zapalenie bitu `SYS_DATA_PROVIDER_STATE_UP`, powiadomienie użytkowników `rx(ctx, id, NULL, 1)`).
- **Wejście w `STATE_RECONNECTING`:**
  1. Wywołuje `sys_mqtt_provider_set_connection_state(false)` -> `sys_data_provider_set_up(&providers[i], false)` (zgaszenie `UP`, powiadomienie `rx(ctx, id, NULL, 0)`, kolejne `sys_data_provider_send` zwracają `ERR_PROV_DOWN`).
  2. Zamyka gniazdo (`sys_wifi_socket_close`) i po krótkim opóźnieniu ponawia procedurę połączenia.

### C. Pętla robocza (`mqtt_worker_task`)
W każdym kroku (wydzielona testowalna funkcja `sys_mqtt_provider_step()` wywoływana w pętli zadania; przy niezainicjalizowanym module `s_mgr.mutex == NULL` natychmiast wraca bez żadnych wywołań):
1. Jeśli sesja nie jest `ONLINE`: wykonuje krok maszyny stanów połączenia (`sys_wifi_connect` -> `sys_wifi_socket_open` -> `sys_mqtt_client_connect` -> `sys_mqtt_client_yield` aż `sys_mqtt_client_is_connected()`).
2. Jeśli sesja jest `ONLINE`:
   - pobiera wpisy najpierw ze wspólnego `s_mgr.urgent_rb`, a następnie ze wspólnego `s_mgr.tx_rb` (`xRingbufferReceive`),
   - z pierwszego bajtu wpisu odczytuje `provider_id = item[0]`, pod krótką blokadą `s_mgr.mutex` kopiuje lokalnie `pub_topic` aktywnego slotu o tym `id` i zwalnia muteks,
   - jeśli provider nie istnieje (usunięty przed wysłaniem) lub ma pusty `pub_topic`, bezpiecznie porzuca wpis przez `vRingbufferReturnItem()`; w przeciwnym razie wysyła `sys_mqtt_client_publish(mqtt, topic_copy, item + 1, item_len - 1)` i zwalnia wpis przez `vRingbufferReturnItem()`,
   - wywołuje `sys_mqtt_client_yield(s_mgr.mqtt)` (odbiór, parser, wywołania callbacków `on_message`/`on_subscribe`/`on_publish`/`on_unsubscribe`, Keep-Alive).
3. W razie błędu `err_h != NULL` z `publish` lub `yield`: wywołuje `err_report(err)` i przechodzi do `STATE_RECONNECTING`.
4. Czeka na powiadomienie `ulTaskNotifyTake(pdTRUE, pdMS_TO_TICKS(10))`.

---

## 6. Strategia testów jednostkowych (TDD w `test_host/`) i mockowanie zależności

Aby przetestować `sys_mqtt_provider` w **100% izolacji** na PC (Unity + `fake_freertos.h`), wszystkie istniejące moduły, od których zależy mediator, są podmieniane na etapie linkowania (*Link-Time Seam*, slajd 77 prezentacji):

### A. Sposób mockowania istniejących części projektu

1. **Mock `sys_wifi` (`mock_sys_wifi.c` implementujący `sys_wifi.h`):**
   - Zastępuje `sys_wifi.c` bez zależności od ESP-IDF/lwIP.
   - **Spy:** zlicza wywołania `sys_wifi_connect`, `sys_wifi_disconnect`, `sys_wifi_socket_open` (zapisując ostatnie `host` i `port`), `sys_wifi_socket_close`, `sys_wifi_send`, `sys_wifi_receive`.
   - **Stub:** pozwala ustawiać zwracane błędy `err_h` (`ERR_WIFI_TIMEOUT`, `ERR_WIFI_SOCKET`, `ERR_WIFI_HW`), stan połączenia (`is_connected`, `is_ip_acquired`) oraz wynik `int` z `send`/`receive`.

2. **Mock `sys_mqtt_client` (`mock_sys_mqtt_client.c` implementujący `sys_mqtt_client.h`):**
   - Zastępuje `sys_mqtt_client.c` (oraz pośrednio `sys_mqtt_codec.c`).
   - **Spy:** przechwytuje wstrzyknięty `transport_ops` + `transport_ctx`, wszystkie 4 callbacki (`message_cb`, `subscribe_cb`, `publish_cb`, `unsubscribe_cb`, `user_ctx`) oraz historię wywołań `connect`, `disconnect`, `publish`, `subscribe`, `unsubscribe`, `yield`.
   - **Test Triggers:** `mock_mqtt_trigger_message(topic, payload, len)`, `mock_mqtt_trigger_suback(msg_id, rc)`, `mock_mqtt_trigger_puback(msg_id)`, `mock_mqtt_trigger_unsuback(msg_id)`.
   - **Stub:** steruje `is_connected` oraz wstrzykuje błędy `err_h` (`ERR_MQTT_TIMEOUT`, `ERR_MQTT_TRANSPORT`).

3. **Mock `sys_data_provider` (`mock_sys_data_provider.c` implementujący `sys_data_provider_driver.h`):**
   - Zastępuje globalny rejestr `sys_data_provider.c`.
   - Implementuje `sys_data_provider_add` (`ERR_PROV_EXISTS`, `ERR_PROV_FULL`), `sys_data_provider_remove` (sprawdza `OPEN`, `busy`, `SYSTEM` i wywołuje `p->destroy(p)`), `sys_data_provider_set_up` oraz `sys_data_provider_deliver` (z możliwością wywołania `p->send(..., NOWAIT)` z wnętrza `deliver`).

4. **Stuby FreeRTOS i bufora kołowego (`fake_freertos.h` + `mock_ringbuf.c`):**
   - `fake_freertos.h`: `fake_freertos_reset()` w `setUp()`, `fake_tick_advance()` dla opóźnień reconnectu, `fake_heap_set_limit(0)` dla `ERR_MQTT_NO_MEM`.
   - `mock_ringbuf.c`: deterministyczna kolejka FIFO w pamięci RAM implementująca `xRingbufferCreate`, `xRingbufferSendAcquire`, `xRingbufferSendComplete`, `xRingbufferReceive`, `vRingbufferReturnItem` i `vRingbufferDelete` (ze zliczaniem aktywnych uchwytów, rejestracją `xTicksToWait` oraz możliwością symulacji przepełnienia kolejki -> `ERR_PROV_BUSY` lub błędu alokacji `NULL` -> `ERR_MQTT_NO_MEM` w `init()`).

### B. Kluczowe scenariusze testowe (`test_mqtt_provider.c`)
Szczegółowy wykaz wszystkich przypadków testowych znajduje się w pliku `SYS_MQTT_PROVIDER_TESTPLAN.md`.

---

## 7. Kolejność implementacji

1. **Krok 1 (Struktury, `init`/`deinit` i adapter transportu):** implementacja `s_mgr`, wspólnych statycznych `tx_rb`/`urgent_rb`, `s_wifi_transport_ops`, rejestracji 4 callbacków Obserwatora oraz `create`/`destroy` z integracją `sys_data_provider_add`/`remove`.
2. **Krok 2 (Ścieżka TX):** implementacja `sys_mqtt_tx_f` z 1-bajtowym prefiksem `id` (`xRingbufferSendAcquire`/`Complete`) oraz flagami `URGENT` i `NOWAIT`.
3. **Krok 3 (Obserwator RX i potwierdzenia):** implementacja `on_message`, `on_subscribe`, `on_publish`, `on_unsubscribe` i routingu do `sys_data_provider_deliver`.
4. **Krok 4 (Krok roboczy `step` i `mqtt_worker_task`):** maszyna stanów połączenia (`sys_wifi_connect` -> `sys_wifi_socket_open` -> `sys_mqtt_client_connect`), opróżnianie wspólnych kolejek (w tym odrzucanie osieroconych ramek), `yield()`, `sys_data_provider_set_up` oraz reconnect.
5. **Krok 5 (C API i handlery `cmd_f`):** zmiana i odczyt tematów `pub`/`sub` po `uint8_t id`.

---

## 8. Uzasadnienie decyzji projektowych

| Wybrane rozwiązanie | Odrzucona alternatywa | Dlaczego wybrano to rozwiązanie? |
| :--- | :--- | :--- |
| **Wspólna para ringbufferów (`tx_rb` + `urgent_rb`) tworzona raz w `init()`, z prefiksem `[1B id]`** | Osobne `xRingbufferCreate()` dla każdego z 10 slotów w `create()` | **Zgodność z Regułą 3 *The Power of Ten*:** brak alokacji na stercie po etapie inicjalizacji (nawet przy tworzeniu/usuwaniu providerów w runtime) oraz ok. 6x mniejsze zużycie RAM (~5 KB zamiast ~30 KB). Kosztem jest współdzielenie pasma w zwykłym `tx_rb`, przed czym pilne ramki chroni osobny `urgent_rb`. |
| **Wzorzec Mediatora + Obserwatora (`sys_mqtt_provider`)** | Bezpośrednie zależności `sys_mqtt_client` <-> `sys_wifi` | Zachowuje pełną niezależność i testowalność `sys_wifi` oraz `sys_mqtt_client` w izolacji (SOLID). |
| **Wydzielenie `sys_mqtt_provider_step()` poza pętlę `while (1)`** | Cała logika zaszyta w nieskończonej pętli zadania RTOS | Pozwala testować maszynę stanów połączenia, priorytetyzację `urgent_rb`/`tx_rb` i reconnect deterministycznie w `test_host/`. |
| **Podmiana zależności przy linkowaniu (`mock_sys_wifi`, `mock_sys_mqtt_client`, `mock_sys_data_provider`)** | Dodawanie sztucznych vtable do wszystkich modułów | Brak narzutu wywołań pośrednich w firmware produkcyjnym (Reguła 9 *The Power of Ten*) przy 100% izolacji w testach jednostkowych. |
| **Brak `s_mgr.mutex` w `sys_mqtt_tx_f`** | Blokowanie `s_mgr.mutex` podczas kolejkowania TX | Spełnia wymóg `sys_data_provider_driver.h`: `NOWAIT` jest nieblokujące i bezpieczne do wywołania nawet z wątku RX bez ryzyka zakleszczenia. |

---

## 9. Plan integracji z systemem

```c
// 1. Inicjalizacja rejestru providerów RunIT
ERR_TRY(sys_data_provider_init());

// 2. Inicjalizacja adaptera Wi-Fi (err_h / ERR_MOD_SYS_WIFI)
static sys_wifi_t s_wifi;
ERR_TRY(sys_wifi_init(&s_wifi));
ERR_TRY(sys_wifi_configure(&s_wifi, CONFIG_WIFI_SSID, CONFIG_WIFI_PASSWORD));

// 3. Inicjalizacja klienta MQTT (wymaga poprawnego transport_ops już w init)
static sys_mqtt_client_t s_mqtt;
ERR_TRY(sys_mqtt_client_init(&s_mqtt, sys_mqtt_provider_get_transport_ops(), &s_wifi,
                             client_id));

// 4. Inicjalizacja Mediatora (tworzy wspólne bufory, rejestruje callbacki i startuje worker)
ERR_TRY(sys_mqtt_provider_init(&s_wifi, &s_mqtt, CONFIG_MQTT_BROKER_HOST, CONFIG_MQTT_BROKER_PORT));

// 5. Utworzenie providerów MQTT (bez alokacji dynamicznej, dowolne uint8_t id 0..255)
ERR_TRY(sys_mqtt_provider_create("devices/node1/telemetry", "", 0x10));
ERR_TRY(sys_mqtt_provider_create("devices/node1/resp", "devices/node1/cmd", 0x11));
```
