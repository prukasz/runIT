# Moduł: sys_mqtt_client

Projekt techniczny wbudowanej biblioteki protokołu MQTT 3.1.1 (`sys_mqtt_client`) oraz warstwy kodera/dekodera (`sys_mqtt_codec`) dla systemu RunIT, opartej na wzorcach obiektowych w języku C (`typedef` `*_t`), wstrzykiwaniu zależności transportowych (Virtual API), maszynie stanów ze strumieniowym dekoderem pakietów (Streaming Parser), obsłudze asynchronicznych powiadomień zwrotnych (Callbacks), natywnym systemie błędów łańcuchowych `err_h` (`ERR_MOD_MQTT`) oraz wielowątkowej synchronizacji przy użyciu muteksów FreeRTOS.

---

## 1. Cel i zakres

Komponent `sys_mqtt_client` realizuje zadanie niezależnego, lekkiego klienta protokołu **MQTT w wersji 3.1.1** (OASIS Standard) dedykowanego dla mikrokontrolerów z rodziny ESP32 pod kontrolą systemu czasu rzeczywistego FreeRTOS, z pełną możliwością kompilacji i testowania na maszynie deweloperskiej (PC / Linux / Windows).

### Główne cele architektoniczne:
1. **Odseparowanie od warstwy fizycznej (Dependency Inversion Principle - SOLID):**
   Klient MQTT nie posiada żadnej bezpośredniej wiedzy o medium transmisyjnym (Wi-Fi, Ethernet, GSM/LTE, Bluetooth) ani o bibliotekach sieciowych (ESP-IDF, LwIP, BSD Sockets). Cała komunikacja odbywa się za pośrednictwem wstrzykiwanej struktury wskaźników operacji transportowych (`sys_mqtt_transport_ops_t`).
2. **Wzorzec Obiektowy w C (Object Pattern):**
   Wszystkie funkcje biblioteki przyjmują jako pierwszy argument wskaźnik na instancję (`sys_mqtt_client_t *self`). Moduł nie zawiera ukrytego stanu globalnego ani zmiennych statycznych, co zapewnia pełną reentrancyjność i możliwość uruchomienia wielu niezależnych klientów MQTT w jednym systemie.
3. **Natywna obsługa błędów RunIT (`MUST_USE err_h` i `sys_mqtt_errors.h`):**
   Każda operacja mogąca zakończyć się niepowodzeniem zwraca uchwyt błędu `err_h` (`NULL` = sukces) z wykorzystaniem tagów modułu `ERR_MOD_MQTT` (20u). Zapewnia to zachowanie przyczyn źródłowych (Root Cause), kontekstu wywołania oraz spójne propagowanie przez `ERR_TRY()`.
4. **Dekoder strumieniowy (Streaming Parser) i obsługa fragmentacji:**
   Strumień TCP z natury nie zachowuje granic wiadomości (może dzielić pakiety MQTT na małe fragmenty lub sklejać wiele pakietów w jednej ramce TCP). Moduł implementuje deterministyczną maszynę stanów parsera oraz enkodowanie/dekodowanie pól o zmiennej długości (*Variable Byte Integer Remaining Length*), składając pakiety w locie.
5. **Powiadomienia asynchroniczne (Wzorzec Obserwatora - Podejście A):**
   Obsługa zdarzeń protokołu poprzez dedykowane wskaźniki funkcyjne:
   - `message_cb` (`on_message`): nadejście publikacji na subskrybowany temat,
   - `subscribe_cb` (`on_subscribe`): odebranie potwierdzenia subskrypcji `SUBACK` od brokera z kodem zwrotnym i identyfikatorem wiadomości (`msg_id`),
   - `publish_cb` (`on_publish`): potwierdzenie dostarczenia wiadomości (`PUBACK` dla QoS 1 lub natychmiastowe wypchnięcie dla QoS 0),
   - `unsubscribe_cb` (`on_unsubscribe`): odebranie potwierdzenia wyrejestrowania `UNSUBACK`.
6. **Nadzorowanie sesji (Keep-Alive):**
   Wbudowany mechanizm okresowej transmisji pakietów `PINGREQ` w przypadku bezczynności łącza oraz weryfikacja odpowiedzi `PINGRESP` zapobiegająca zerwaniu sesji przez broker.
7. **Synchronizacja wielowątkowa (Thread Safety & Mutex):**
   Zabezpieczenie bufora nadawczego `tx_buffer` i operacji `send()` przed zniszczeniem danych w strumieniu TCP (*frame interleaving*) za pomocą muteksu FreeRTOS, z bezwzględnym zakazem blokowania muteksem pętli odbiorczej (`receive`) oraz wywołań callbacków użytkownika.

---

## 2. Architektura

### A. Komponenty, zależności i warstwy

Moduł `sys_mqtt_client` wraz z kodekiem `sys_mqtt_codec` tworzy spójną warstwę protokołu aplikacyjnego RunIT, całkowicie odizolowaną od konkretnego sprzętu sieciowego (`sys_wifi`):

```mermaid
graph TD
    subgraph "Warstwa Wyższa (Aplikacja / Mediator RunIT)"
        PROV["sys_mqtt_provider<br>(Mediator & Driver sys_data_provider)"]
        APP_CMD["Komendy systemowe / Router RunIT"]
    end

    subgraph "Moduł sys_mqtt_client (Ta Biblioteka)"
        API["Publiczne C API<br>(Zwraca MUST_USE err_h)"]
        MUTEX["FreeRTOS Mutex<br>(Ochrona sekcji nadawczej)"]
        TX_BUF["Bufor Roboczy TX<br>(640 B)"]
        CODEC["sys_mqtt_codec<br>(Bezstanowy Enkoder/Dekoder MQTT 3.1.1)"]
        
        PARSER["Streaming Parser<br>(READ_TYPE -> READ_LENGTH -> READ_PAYLOAD)"]
        RX_BUF["Bufor Roboczy RX<br>(640 B)"]
        
        DISPATCH["Dyspozytor Pakietów<br>(sys_mqtt_client_dispatch_packet)"]
        CB["Callbacki Obserwatora<br>(on_message, on_subscribe, on_publish)"]
        KA["Nadzorca Keep-Alive<br>(last_activity, ping_outstanding)"]
    end

    subgraph "System Błędów RunIT"
        ERRS["errors/sys_mqtt_errors.h<br>(ERR_MOD_MQTT = 20u)"]
    end

    subgraph "Warstwa Abstrakcji Transportu (Virtual API)"
        OPS["sys_mqtt_transport_ops_t<br>(.send, .receive)"]
    end

    subgraph "Warstwa Fizyczna / Sieciowa (Wstrzykiwana)"
        WIFI["Adapter Wi-Fi / LwIP Sockets<br>(sys_wifi)"]
        MOCK["Mock Transportu PC<br>(Memory Loopback / Test Socket)"]
    end

    PROV -->|Wywołania API| API
    APP_CMD -->|Bezpośredni publish| API

    API -->|Zgłaszanie i propagacja err_h| ERRS
    CODEC -->|Zgłaszanie błędów protokołu/bufora| ERRS

    API -->|1. Blokada muteksu| MUTEX
    MUTEX -->|2. Serializacja ramki| CODEC
    CODEC -->|3. Zapis do bufora| TX_BUF
    TX_BUF -->|4. Atomowy send| OPS
    MUTEX -.->|5. Zwolnienie muteksu| API

    API -->|Pętla yield| KA
    API -->|Pętla yield bez muteksu!| OPS
    OPS -->|Odbiór bajtów ze strumienia| PARSER
    PARSER -->|Akumulacja ramki| RX_BUF
    PARSER -->|Kompletna ramka| DISPATCH
    DISPATCH -->|Parsowanie Zero-Copy| CODEC
    DISPATCH -->|Wywołanie powiadomień| CB

    CB -->|on_message / on_subscribe / on_publish| PROV

    OPS -->|Produkcja na ESP32| WIFI
    OPS -->|Testy jednostkowe na PC| MOCK
```

### B. Podział na pliki i jednokierunkowa hierarchia zależności (DAG)

Zależności `#include` są ściśle jednokierunkowe (brak cyklicznych włączeń nagłówków):
`errors/sys_mqtt_errors.h` $\longrightarrow$ `sys_mqtt_codec.h` $\longrightarrow$ `sys_mqtt_client.h` $\longrightarrow$ `sys_mqtt_provider.h`

- `errors/sys_mqtt_errors.h` / `errors/sys_mqtt_errors.c`: Definicje kodów błędów w standardzie RunIT (`ERR_MOD_MQTT = 20u`) dostępne bezpośrednio dla kodeka, klienta oraz providera.
- `sys_mqtt_codec.h`: Niskopoziomowy, bezstanowy interfejs kodera i dekodera ramek MQTT 3.1.1 (Protocol Codec / Framing API). Zawiera podstawowe typy protokołu (`sys_mqtt_packet_type_t`, `sys_mqtt_qos_t`) oraz czyste funkcje budowania, rozpoznawania i rozpakowywania pakietów. **Nie zależy od `sys_mqtt_client.h` ani od muteksów.**
- `sys_mqtt_codec.c`: Implementacja algorytmów binarnych formatowania i parsowania ramek MQTT 3.1.1. Brak zależności od gniazd sieciowych i sterty (`malloc`). Zwraca precyzyjne błędy `ERR_MQTT_PROTOCOL`, `ERR_MQTT_BUFFER_FULL` i `ERR_MQTT_BAD_ARG`.
- `sys_mqtt_client.h`: Publiczny interfejs klienta sesji (dołącza `sys_mqtt_codec.h` na początku pliku). Zawiera definicje `typedef` maszyn stanów klienta i parsera, interfejs transportowy `sys_mqtt_transport_ops_t`, callbacki asynchroniczne, strukturę `sys_mqtt_client_t` oraz metody zwracające `MUST_USE err_h`.
- `sys_mqtt_client.c`: Implementacja orkiestracji klienta: zarządzanie stanem sesji, synchronizacja muteksem FreeRTOS, nadzorca Keep-Alive, silnik `sys_mqtt_client_parser_feed()`, dyspozytor `sys_mqtt_client_dispatch_packet()` oraz wywołania callbacków.

### C. Granica logiki i izolacja środowiskowa
- **Czysta logika protokołu (w 100% testowalna na PC):**
  - Budowanie binarnych nagłówków stałych i zmiennych MQTT.
  - Enkodowanie i dekodowanie pola *Remaining Length* (od 1 do 4 bajtów).
  - Składanie pofragmentowanych ramek w Streaming Parserze.
  - Generowanie identyfikatorów wiadomości `packet_id_counter`.
  - Parsowanie pakietów przychodzących (`CONNACK`, `SUBACK`, `PUBACK`, `PUBLISH`, `PINGRESP`).
  - System `core/errors` działa natywnie w testach hostowych PC (`test_host/` z `Unity`), dzięki czemu testy na PC bezpośrednio weryfikują tagi błędów (`TEST_ASSERT_ERR_TAG`, `err_root_tag(err) == ERR_MQTT_*`) oraz brak wycieków bloków z puli błędów (`ASSERT_POOL_FULL`).
- **Zależności systemowe i ich izolacja:**
  - Wymagany prymityw synchronizacji w kliencie: `SemaphoreHandle_t` z FreeRTOS (`xSemaphoreCreateMutex`, `xSemaphoreTake`, `xSemaphoreGive`, `vSemaphoreDelete`).
  - W środowisku testowym `test_host/` platformowe nagłówki FreeRTOS i logowania zastępowane są przez stuby hostowe (`host_mocks.h`).
  - Warstwa I/O sieciowego jest w 100% odizolowana dzięki interfejsowi `sys_mqtt_transport_ops_t`.

---

## 3. Interfejs publiczny

### A. Typy i struktury danych

#### 1. Podstawowe typy protokołu MQTT 3.1.1 (zdefiniowane w `sys_mqtt_codec.h`)
```c
typedef enum sys_mqtt_packet_type {
    SYS_MQTT_PKT_CONNECT     = 0x10,
    SYS_MQTT_PKT_CONNACK     = 0x20,
    SYS_MQTT_PKT_PUBLISH     = 0x30,
    SYS_MQTT_PKT_PUBACK      = 0x40,
    SYS_MQTT_PKT_SUBSCRIBE   = 0x82,
    SYS_MQTT_PKT_SUBACK      = 0x90,
    SYS_MQTT_PKT_UNSUBSCRIBE = 0xA2,
    SYS_MQTT_PKT_UNSUBACK    = 0xB0,
    SYS_MQTT_PKT_PINGREQ     = 0xC0,
    SYS_MQTT_PKT_PINGRESP    = 0xD0,
    SYS_MQTT_PKT_DISCONNECT  = 0xE0
} sys_mqtt_packet_type_t;

typedef enum sys_mqtt_qos {
    SYS_MQTT_QOS_0 = 0, // At most once (brak potwierdzenia)
    SYS_MQTT_QOS_1 = 1, // At least once (potwierdzenie PUBACK)
    SYS_MQTT_QOS_2 = 2  // Exactly once
} sys_mqtt_qos_t;
```

#### 2. Stałe oraz stany klienta i parsera (zdefiniowane w `sys_mqtt_client.h`)
```c
#define SYS_MQTT_CLIENT_ID_MAX        32u
#define SYS_MQTT_DEFAULT_KEEPALIVE_S  60u
#define SYS_MQTT_MAX_MSG_SIZE         512u
#define SYS_MQTT_CLIENT_BUFFER_SIZE   640u  // 512 B ładunek RunIT + 64 B topic + nagłówki MQTT

typedef enum sys_mqtt_client_state {
    SYS_MQTT_STATE_DISCONNECTED = 0,
    SYS_MQTT_STATE_CONNECTING,
    SYS_MQTT_STATE_CONNECTED,
    SYS_MQTT_STATE_ERROR
} sys_mqtt_client_state_t;

typedef enum sys_mqtt_parser_state {
    SYS_MQTT_PARSER_READ_TYPE = 0, // Oczekiwanie na pierwszy bajt nagłówka stałego
    SYS_MQTT_PARSER_READ_LENGTH,   // Dekodowanie 1..4 bajtów Remaining Length
    SYS_MQTT_PARSER_READ_PAYLOAD   // Akumulacja ładunku do osiągnięcia pełnej ramki
} sys_mqtt_parser_state_t;
```

#### 3. Kontrakt interfejsu transportowego (Virtual API)
```c
typedef struct sys_mqtt_transport_ops {
    int (*send)(void *context, const uint8_t *data, size_t len);
    int (*receive)(void *context, uint8_t *buf, size_t max_len);
} sys_mqtt_transport_ops_t;
```

#### 4. Wskaźniki funkcji zwrotnych (Callbacks - Podejście A)
```c
typedef struct sys_mqtt_client sys_mqtt_client_t;

// Odbiór wiadomości PUBLISH
typedef void (*sys_mqtt_message_callback_t)(void *ctx, const char *topic, 
                                           const uint8_t *payload, size_t payload_len);

// Potwierdzenie subskrypcji SUBACK
typedef void (*sys_mqtt_subscribe_callback_t)(sys_mqtt_client_t *client,
                                             uint16_t msg_id,
                                             uint8_t return_code,
                                             void *user_ctx);

// Potwierdzenie publikacji (PUBACK dla QoS 1 lub wysłanie dla QoS 0)
typedef void (*sys_mqtt_publish_callback_t)(sys_mqtt_client_t *client,
                                           uint16_t msg_id,
                                           void *user_ctx);

// Potwierdzenie odsubskrybowania UNSUBACK
typedef void (*sys_mqtt_unsubscribe_callback_t)(sys_mqtt_client_t *client,
                                               uint16_t msg_id,
                                               void *user_ctx);
```

#### 5. Główna struktura instancji klienta (`sys_mqtt_client_t`)
```c
struct sys_mqtt_client {
    // 1. Wstrzyknięty transport (Dependency Inversion)
    const sys_mqtt_transport_ops_t *transport_ops;
    void *transport_ctx;

    // 2. Stan sesji i parametry protokołu
    sys_mqtt_client_state_t state;
    uint16_t packet_id_counter;
    char client_id[SYS_MQTT_CLIENT_ID_MAX];
    uint16_t keepalive_sec;
    uint32_t last_activity_time_ms;
    bool ping_outstanding;

    // 3. Stan dekodera strumieniowego (Streaming Parser)
    sys_mqtt_parser_state_t parser_state;
    size_t rx_total_len;
    size_t rx_consumed_len;
    size_t rx_remaining_len;

    // 4. Mechanizm powiadomień (Observer Pattern / Callbacks)
    sys_mqtt_message_callback_t     message_cb;
    sys_mqtt_subscribe_callback_t   subscribe_cb;
    sys_mqtt_publish_callback_t     publish_cb;
    sys_mqtt_unsubscribe_callback_t unsubscribe_cb;
    void *user_ctx;

    // 5. Synchronizacja wielowątkowa (Thread Safety)
    SemaphoreHandle_t mutex;

    // 6. Bufory robocze serializacji i deserializacji
    uint8_t tx_buffer[SYS_MQTT_CLIENT_BUFFER_SIZE];
    uint8_t rx_buffer[SYS_MQTT_CLIENT_BUFFER_SIZE];
};
```

---

### B. Deklaracje funkcji klienta i kontrakty operacyjne

#### 1. Inicjalizacja i cykl życia obiektu
```c
MUST_USE err_h sys_mqtt_client_init(sys_mqtt_client_t *self,
                                    const sys_mqtt_transport_ops_t *transport_ops,
                                    void *transport_ctx,
                                    const char *client_id);
```
- **Warunki wstępne:** `self != NULL`, `client_id != NULL`. `transport_ops` może być `NULL` i zostać wstrzyknięty później przez setter.
- **Działanie:** Zeruje strukturę instancji, kopiuje `client_id`, ustawia domyślne parametry (Keep-Alive = 60 s, stan = `SYS_MQTT_STATE_DISCONNECTED`), tworzy muteks `self->mutex = xSemaphoreCreateMutex()`.
- **Zwraca:** `NULL` przy sukcesie; `ERR_MQTT_BAD_ARG`, `ERR_MQTT_NO_MEM` w razie błędu alokacji muteksu.

```c
MUST_USE err_h sys_mqtt_client_deinit(sys_mqtt_client_t *self);
```
- **Działanie:** Jeśli klient jest połączony, podejmuje próbę wysłania `DISCONNECT`, bezpiecznie niszczy muteks `vSemaphoreDelete()` i zeruje stan obiektu.
- **Zwraca:** `NULL` przy sukcesie lub `ERR_MQTT_BAD_ARG`.

#### 2. Konfiguratory i gettery (Accessors / Mutators)
```c
MUST_USE err_h sys_mqtt_client_set_transport(sys_mqtt_client_t *self,
                                             const sys_mqtt_transport_ops_t *transport_ops,
                                             void *transport_ctx);
MUST_USE err_h sys_mqtt_client_set_keepalive(sys_mqtt_client_t *self, uint16_t keepalive_sec);
MUST_USE err_h sys_mqtt_client_set_message_callback(sys_mqtt_client_t *self, sys_mqtt_message_callback_t cb, void *user_ctx);
MUST_USE err_h sys_mqtt_client_set_subscribe_callback(sys_mqtt_client_t *self, sys_mqtt_subscribe_callback_t cb);
MUST_USE err_h sys_mqtt_client_set_publish_callback(sys_mqtt_client_t *self, sys_mqtt_publish_callback_t cb);
MUST_USE err_h sys_mqtt_client_set_unsubscribe_callback(sys_mqtt_client_t *self, sys_mqtt_unsubscribe_callback_t cb);
```
- **Gettery (bezbłędne odczyty stanu):**
  - `sys_mqtt_client_state_t sys_mqtt_client_get_state(const sys_mqtt_client_t *self);`
  - `bool sys_mqtt_client_is_connected(const sys_mqtt_client_t *self);`
  - `const char *sys_mqtt_client_get_client_id(const sys_mqtt_client_t *self);`
  - `uint16_t sys_mqtt_client_get_keepalive(const sys_mqtt_client_t *self);`

#### 3. Operacje protokołu MQTT
```c
MUST_USE err_h sys_mqtt_client_connect(sys_mqtt_client_t *self, const char *broker_ip, uint16_t port);
```
- **Działanie:** Pobiera muteks nadawczy, buduje w `tx_buffer` pakiet `CONNECT` (Clean Session = 1, Keep-Alive, `client_id`, a gdy ustawiono dane logowania (`sys_mqtt_client_set_credentials`) także nazwa użytkownika i hasło; hasło tylko z nazwą użytkownika), wysyła go przez `transport_ops->send()` i zwalnia muteks. Przestawia stan na `SYS_MQTT_STATE_CONNECTING`.
- **Zwraca:** `NULL` po wysłaniu; `ERR_MQTT_BAD_ARG`, `ERR_MQTT_MUTEX_TIMEOUT`, `ERR_MQTT_TRANSPORT`.

```c
MUST_USE err_h sys_mqtt_client_disconnect(sys_mqtt_client_t *self);
```
- **Działanie:** Wysyła pakiet `DISCONNECT`, przestawia stan na `SYS_MQTT_STATE_DISCONNECTED`.
- **Zwraca:** `NULL` przy sukcesie lub kod błędu transportu.

```c
MUST_USE err_h sys_mqtt_client_publish(sys_mqtt_client_t *self, const char *topic, const uint8_t *payload, size_t len);
```
- **Działanie:** Pomocnik publikacji dla domyślnego poziomu QoS 0. Równoważny wywołaniu `sys_mqtt_client_publish_ex(self, topic, payload, len, SYS_MQTT_QOS_0, false, NULL)`.

```c
MUST_USE err_h sys_mqtt_client_publish_ex(sys_mqtt_client_t *self, const char *topic, const uint8_t *payload,
                                          size_t len, sys_mqtt_qos_t qos, bool retain, uint16_t *out_msg_id);
```
- **Warunki wstępne:** `self != NULL`, `topic != NULL`, klient w stanie `CONNECTED`, `len <= SYS_MQTT_MAX_MSG_SIZE`.
- **Działanie:**
  1. Weryfikuje stan połączenia (`ERR_CHECK(self->state == SYS_MQTT_STATE_CONNECTED, ERR_MQTT_NOT_CONNECTED)`).
  2. Pobiera muteks nadawczy (`ERR_CHECK(xSemaphoreTake(...) == pdTRUE, ERR_MQTT_MUTEX_TIMEOUT)`).
  3. Jeśli `qos > 0`, atomowo inkrementuje `packet_id_counter` (pomijając 0) i opcjonalnie zapisuje w `*out_msg_id`.
  4. Formatuje ramkę `PUBLISH` w `tx_buffer` przez `ERR_TRY(sys_mqtt_build_publish(...))`.
  5. Wysyła całą ramkę przez `transport_ops->send()` (przy błędzie zwraca `ERR_MQTT_TRANSPORT`).
  6. Zwalnia muteks `xSemaphoreGive(self->mutex)`.
  7. Dla QoS 0 wywołuje callback `publish_cb(self, 0, user_ctx)` (już poza muteksem).
- **Zwraca:** `NULL` przy sukcesie; `ERR_MQTT_NOT_CONNECTED`, `ERR_MQTT_BUFFER_FULL`, `ERR_MQTT_MUTEX_TIMEOUT`, `ERR_MQTT_TRANSPORT`.

```c
MUST_USE err_h sys_mqtt_client_subscribe(sys_mqtt_client_t *self, const char *topic,
                                         sys_mqtt_message_callback_t cb, void *ctx, uint16_t *out_msg_id);
```
- **Działanie:** Pobiera muteks, alokuje `msg_id`, buduje pakiet `SUBSCRIBE` przez `sys_mqtt_build_subscribe()`, wysyła przez transport i zwraca przypisany identyfikator w `*out_msg_id` (jeśli nie `NULL`).
- **Zwraca:** `NULL` przy sukcesie; `ERR_MQTT_NOT_CONNECTED`, `ERR_MQTT_BAD_ARG`, `ERR_MQTT_TRANSPORT`.

```c
MUST_USE err_h sys_mqtt_client_unsubscribe(sys_mqtt_client_t *self, const char *topic, uint16_t *out_msg_id);
```
- **Działanie:** Wysyła pakiet `UNSUBSCRIBE` dla wskazanego tematu.

```c
MUST_USE err_h sys_mqtt_client_yield(sys_mqtt_client_t *self);
```
- **Warunki wstępne:** Wywoływana cyklicznie w pętli zadania roboczego (np. z interwałem 10–50 ms).
- **Działanie:**
  1. **Obsługa Keep-Alive:** Weryfikuje upływ czasu od `last_activity_time_ms`. Jeśli upłynął interwał Keep-Alive bez odpowiedzi `PINGRESP`, zwraca `ERR_MQTT_TIMEOUT`. Jeśli pora na ping, zajmuje muteks, wysyła `PINGREQ` i zwalnia muteks.
  2. **Odbiór strumienia (BEZ MUTEKSU):** Wywołuje `transport_ops->receive(ctx, buf, max_len)`. Jeśli zwróci błąd `< 0`, zwraca `ERR_MQTT_TRANSPORT`.
  3. **Przetworzenie odebranego bloku:** Przekazuje odczytane bajty do silnika parsera strumieniowego poprzez `ERR_TRY(sys_mqtt_client_parser_feed(self, temp_buf, (size_t)bytes_read))`.
- **Zwraca:** `NULL` przy prawidłowej pracy; `ERR_MQTT_TIMEOUT`, `ERR_MQTT_TRANSPORT`, `ERR_MQTT_PROTOCOL`, `ERR_MQTT_BUFFER_FULL`.

```c
MUST_USE err_h sys_mqtt_client_parser_feed(sys_mqtt_client_t *self, const uint8_t *data, size_t len);
```
- **Rola:** Silnik dekodera strumieniowego (Streaming Parser), który karmi maszynę stanów kolejnymi bajtami ze strumienia TCP i wykrywa moment skompletowania całej ramki.
- **Działanie (przetwarzanie bajtów, aktualizacja `self->parser_state` i test kompletności pakietu):**
  1. W stanie `SYS_MQTT_PARSER_READ_TYPE`: zapisuje 1. bajt do `rx_buffer[0]`, ustawia `rx_consumed_len = 1` i przechodzi do `SYS_MQTT_PARSER_READ_LENGTH`.
  2. W stanie `SYS_MQTT_PARSER_READ_LENGTH`: gromadzi bajty długości w `rx_buffer[1..4]`. Gdy bit kontynuacji `0x80` jest równy `0`, wywołuje `ERR_TRY(sys_mqtt_codec_decode_remaining_length(&self->rx_buffer[1], self->rx_consumed_len - 1u, &self->rx_remaining_len, &consumed))` i wylicza całkowitą długość ramki: `rx_total_len = rx_consumed_len + rx_remaining_len`. Jeśli `rx_remaining_len == 0` (np. `PINGRESP`), ramka jest kompletna już po 2 bajtach $\rightarrow$ od razu wywołuje `ERR_TRY(sys_mqtt_client_dispatch_packet(self))` i resetuje stan na `READ_TYPE`. W przeciwnym razie ustawia `parser_state = SYS_MQTT_PARSER_READ_PAYLOAD`.
  3. W stanie `SYS_MQTT_PARSER_READ_PAYLOAD`: gromadzi bajty ładunku w `rx_buffer` i zwiększa `rx_consumed_len`. **Sprawdza warunek kompletności pakietu: `self->rx_consumed_len == self->rx_total_len`**. Po jego spełnieniu wywołuje `ERR_TRY(sys_mqtt_client_dispatch_packet(self))` i resetuje `parser_state` z powrotem na `SYS_MQTT_PARSER_READ_TYPE`.
- **Zwraca:** `NULL` w razie sukcesu; `ERR_MQTT_BAD_ARG`, `ERR_MQTT_PROTOCOL`, `ERR_MQTT_BUFFER_FULL` (lub błąd zwrócony przez dyspozytora).

```c
MUST_USE err_h sys_mqtt_client_dispatch_packet(sys_mqtt_client_t *self);
```
- **Rola:** Główny dyspozytor / demultiplekser odebranych pakietów MQTT (Dispatcher Pattern).
- **Działanie:**
  1. Odczytuje typ pakietu z pierwszego bajtu bufora `rx_buffer` za pomocą `ERR_TRY(sys_mqtt_get_packet_type(self->rx_buffer, self->rx_consumed_len, &pkt_type))`.
  2. W instrukcji `switch (pkt_type)` deleguje ramkę do właściwego dekodera z `sys_mqtt_codec.h` (`ERR_TRY(sys_mqtt_parse_*)`).
  3. Aktualizuje wewnętrzny stan sesji (`state`, `ping_outstanding`). W przypadku odmowy `CONNACK` zwraca `ERR_MQTT_CONNECT_FAIL`, w przypadku odmowy `SUBACK` (0x80) zwraca `ERR_MQTT_SUB_FAIL`.
  4. Wywołuje odpowiedni callback obserwatora (`message_cb`, `subscribe_cb`, `publish_cb`).
- **Zwraca:** `NULL` przy sukcesie; `ERR_MQTT_PROTOCOL`, `ERR_MQTT_CONNECT_FAIL`, `ERR_MQTT_SUB_FAIL`.

---

### C. Niskopoziomowy interfejs kodera i dekodera ramek (`sys_mqtt_codec.h`)

Wszystkie funkcje modułu kodera to tzw. **czyste funkcje (Pure Functions)** operujące wyłącznie na pamięci przekazanej przez wywołującego. Są całkowicie bezstanowe, nie alokują pamięci na stercie i nie korzystają z FreeRTOS. Zwracają `MUST_USE err_h` (gdzie `NULL` oznacza sukces) oraz wyniki poprzez wskaźniki wyjściowe.

#### 1. Kodowanie i dekodowanie długości (Variable Byte Integer)
```c
MUST_USE err_h sys_mqtt_encode_remaining_length(uint8_t *buf, size_t buf_sz, size_t length, size_t *out_written);
MUST_USE err_h sys_mqtt_decode_remaining_length(const uint8_t *buf, size_t len, size_t *out_len, size_t *consumed);
```
- **`sys_mqtt_encode_remaining_length`:** Koduje wartość `length` w formacie 1..4 bajtów z bitem kontynuacji `0x80`. Zapisuje liczbę zapisanych bajtów w `*out_written`. Zwraca `ERR_MQTT_BUFFER_FULL`, jeśli `buf_sz` jest niewystarczające, lub `ERR_MQTT_PROTOCOL`, gdy `length > 268435455`.
- **`sys_mqtt_decode_remaining_length`:** Dekoduje pole długości ze strumienia bajtów. Zwraca `NULL` przy sukcesie, zapisując długość w `*out_len` i liczbę skonsumowanych bajtów w `*consumed`. Zwraca `ERR_MQTT_PROTOCOL`, gdy pole jest uszkodzone (> 4 bajty z bitem kontynuacji) lub niekompletne.

#### 2. Enkodery ramek sterujących (Serializery / Frame Builders)
```c
MUST_USE err_h sys_mqtt_build_connect(uint8_t *buf, size_t buf_sz, const char *client_id, const char *username,
                                      const char *password, uint16_t keepalive_s, bool clean_session, size_t *out_len);

MUST_USE err_h sys_mqtt_build_publish(uint8_t *buf, size_t buf_sz, const char *topic,
                                      const uint8_t *payload, size_t payload_len,
                                      sys_mqtt_qos_t qos, bool retain, uint16_t msg_id, size_t *out_len);

MUST_USE err_h sys_mqtt_build_subscribe(uint8_t *buf, size_t buf_sz, const char *topic,
                                        sys_mqtt_qos_t qos, uint16_t msg_id, size_t *out_len);

MUST_USE err_h sys_mqtt_build_unsubscribe(uint8_t *buf, size_t buf_sz, const char *topic,
                                          uint16_t msg_id, size_t *out_len);

MUST_USE err_h sys_mqtt_build_pingreq(uint8_t *buf, size_t buf_sz, size_t *out_len);

MUST_USE err_h sys_mqtt_build_disconnect(uint8_t *buf, size_t buf_sz, size_t *out_len);

MUST_USE err_h sys_mqtt_build_puback(uint8_t *buf, size_t buf_sz, uint16_t msg_id, size_t *out_len);
```
- **Kontrakty bezpieczeństwa pamięci:**
  - Jeśli podany bufor wyjściowy `buf` jest zbyt mały (`buf_sz < wyliczony_rozmiar`), funkcja natychmiast zwraca `ERR_MQTT_BUFFER_FULL` wraz z potrzebnym i dostępnym rozmiarem (ochrona przed *Buffer Overflow*).
  - Przy sukcesie zwraca `NULL` i zapisuje w `*out_len` **dokładną liczbę bajtów** sformatowanej ramki.
  - W `sys_mqtt_build_publish`: dla `qos > 0` automatycznie wstawia 2-bajtowy identyfikator `msg_id` w nagłówku zmiennym oraz konfiguruje flagi nagłówka stałego (`0x30 | (qos << 1) | (retain ? 1 : 0)`).

#### 3. Identyfikacja i dekodery ramek sterujących (Deserializery / Frame Parsers - Zero-Copy)
```c
MUST_USE err_h sys_mqtt_get_packet_type(const uint8_t *buf, size_t len, sys_mqtt_packet_type_t *out_type);

MUST_USE err_h sys_mqtt_parse_connack(const uint8_t *buf, size_t len,
                                      uint8_t *out_return_code, bool *out_session_present);

MUST_USE err_h sys_mqtt_parse_publish(const uint8_t *buf, size_t len,
                                      const char **out_topic, size_t *out_topic_len,
                                      const uint8_t **out_payload, size_t *out_payload_len,
                                      sys_mqtt_qos_t *out_qos, uint16_t *out_msg_id);

MUST_USE err_h sys_mqtt_parse_suback(const uint8_t *buf, size_t len,
                                     uint16_t *out_msg_id, uint8_t *out_return_code);

MUST_USE err_h sys_mqtt_parse_puback(const uint8_t *buf, size_t len, uint16_t *out_msg_id);
```
- **`sys_mqtt_get_packet_type`:** Ekstrahuje bity 7..4 pierwszego bajtu nagłówka stałego (`buf[0] & 0xF0`) i zapisuje do `*out_type`. Weryfikuje argumenty (`ERR_MQTT_BAD_ARG`) oraz czy zdekodowany kod nie jest wartością zabronioną/zarezerwowaną w MQTT 3.1.1 (`0x00` lub `0xF0` $\rightarrow$ zwraca `ERR_MQTT_PROTOCOL`). Używana bezpośrednio przez dyspozytora (`ERR_TRY`).
- **Zasada Zero-Copy:**
  - Funkcje parsowania nie kopiują payloadu ani nazwy tematu.
  - `sys_mqtt_parse_publish` ustawia wskaźniki `*out_topic` oraz `*out_payload` bezpośrednio na odpowiednie przesunięcia (offsety) wewnątrz bufora `buf`.
  - Weryfikują zgodność sumarycznej długości pakietu z polem Remaining Length oraz poprawność binarnej struktury protokołu. Zwracają `NULL` przy sukcesie lub `ERR_MQTT_PROTOCOL` / `ERR_MQTT_BAD_ARG` w razie wykrycia uszkodzenia ramki.

---

## 4. Zasoby i ograniczenia

1. **Pamięć (RAM / Flash):**
   - **Brak dynamicznej alokacji w pętli roboczej:** Zgodnie z Regułą 3 Power of Ten (slajd 20), po zainicjalizowaniu biblioteka nie wykonuje żadnych wywołań `malloc()` / `free()`. Węzły błędów `err_h` pochodzą ze statycznej puli bloków `err_pool`.
   - **Statyczny narzut pamięciowy:**
     - Bufor nadawczy `tx_buffer`: **640 bajtów**
     - Bufor odbiorczy `rx_buffer`: **640 bajtów**
     - Zmienne stanu, wskaźniki, liczniki: **~80 bajtów**
     - **Całkowity rozmiar instancji `sys_mqtt_client_t`:** **~1360 bajtów**.
   - Instancja może być zadeklarowana statycznie w sekcji `.bss` lub zaalokowana raz podczas startu firmware.
2. **Synchronizacja i wątki:**
   - Obiekt `self->mutex` typu `SemaphoreHandle_t` (FreeRTOS Mutex).
   - Wykorzystuje mechanizm **dziedziczenia priorytetów** (*Priority Inheritance*), zapobiegając inwersji priorytetów w RTOS.
   - Podział sekcji krytycznych gwarantuje, że powolny odbiór sieciowy (`receive`) nigdy nie blokuje nadawania (`publish`), a callbacki nie powodują zakleszczeń (*deadlock-free*).
3. **Maksymalny rozmiar ramki:**
   - Zgodnie ze standardem RunIT `CMD_FRAME_MAX`. Bufor `SYS_MQTT_CLIENT_BUFFER_SIZE` zapewnia miejsce na dane do `CMD_FRAME_MAX`, nazwę tematu oraz nagłówki stałe i zmienne MQTT.
4. **Wydajność czasowa:**
   - Formatowanie i wysłanie ramki QoS 0 w `sys_mqtt_client_publish()` zajmuje ułamki mikrosekund pracy procesora (czas blokady muteksu zależy wyłącznie od przepustowości bufora gniazda TCP).
   - Parser przetwarza strumień bajt po bajcie w buforze `rx_buffer` z zerowym kopiowaniem ładunku aż do momentu skompletowania ramki.

---

## 5. Zachowanie

### A. Maszyna stanów klienta (State Pattern)

```mermaid
stateDiagram-v2
    [*] --> STATE_DISCONNECTED : init()
    
    STATE_DISCONNECTED --> STATE_CONNECTING : connect() [Wysyłka CONNECT]
    
    STATE_CONNECTING --> STATE_CONNECTED : yield() [Odebrano CONNACK (0x00)]
    STATE_CONNECTING --> STATE_ERROR : yield() [ERR_MQTT_CONNECT_FAIL / Timeout]
    
    STATE_CONNECTED --> STATE_CONNECTED : publish() / subscribe() / ping
    STATE_CONNECTED --> STATE_ERROR : ERR_MQTT_TRANSPORT / ERR_MQTT_TIMEOUT
    STATE_CONNECTED --> STATE_DISCONNECTED : disconnect() [Wysyłka DISCONNECT]
    
    STATE_ERROR --> STATE_DISCONNECTED : deinit() / reset łącza
```

### B. Maszyna stanów dekodera strumieniowego (Streaming Parser)

Ze względu na specyfikę strumienia TCP, pakiety mogą docierać poszatkowane na małe fragmenty lub złączone. Parser strumieniowy realizuje precyzyjną maszynę stanów:

```mermaid
stateDiagram-v2
    [*] --> READ_TYPE : Start ramki (init)
    
    READ_TYPE --> READ_LENGTH : Odebrano 1. bajt (Typ pakietu i flagi)
    
    READ_LENGTH --> READ_LENGTH : Kolejny bajt długości (bit kontynuacji == 1)
    READ_LENGTH --> READ_PAYLOAD : Ostatni bajt długości (bit == 0, remaining_len > 0)
    READ_LENGTH --> READ_TYPE : remaining_len == 0 (np. PINGRESP)<br>-> Wywołanie sys_mqtt_client_dispatch_packet()
    
    READ_PAYLOAD --> READ_PAYLOAD : Akumulacja (rx_consumed_len < rx_total_len)
    
    READ_PAYLOAD --> READ_TYPE : rx_consumed_len == rx_total_len<br>-> Wywołanie sys_mqtt_client_dispatch_packet()<br>-> Reset wskaźników
```

Cała logika przejść stanów `self->parser_state` znajduje się w funkcji **`sys_mqtt_client_parser_feed()`** (wywoływanej z `sys_mqtt_client_yield()`):

1. **`SYS_MQTT_PARSER_READ_TYPE`:** Odczyt pierwszego bajtu pakietu (`rx_buffer[0] = byte`), inicjalizacja liczników (`rx_consumed_len = 1`, `rx_remaining_len = 0`) oraz przejście do `self->parser_state = SYS_MQTT_PARSER_READ_LENGTH`.
2. **`SYS_MQTT_PARSER_READ_LENGTH`:** Pobieranie kolejnych bajtów pola *Remaining Length* (1..4 bajtów) do `rx_buffer[1..4]`. Gdy bit kontynuacji (`0x80`) jest zgaszony, parser deleguje dekodowanie do `sys_mqtt_codec_decode_remaining_length(&self->rx_buffer[1], self->rx_consumed_len - 1u, &self->rx_remaining_len, &consumed)` i wylicza rozmiar całej ramki: `rx_total_len = rx_consumed_len + rx_remaining_len`.
   - **Przypadek brzegowy (`rx_remaining_len == 0`):** Dla pakietów bez ładunku (np. `PINGRESP`), ramka jest już kompletna (`rx_consumed_len == rx_total_len`), więc natychmiast wywoływany jest dyspozytor `sys_mqtt_client_dispatch_packet()` i parser wraca do `SYS_MQTT_PARSER_READ_TYPE`.
   - Gdy `rx_remaining_len > 0`, parser przechodzi do `self->parser_state = SYS_MQTT_PARSER_READ_PAYLOAD`.
3. **`SYS_MQTT_PARSER_READ_PAYLOAD`:** Dopisywanie kolejnych bajtów ładunku do `rx_buffer` i zwiększanie `rx_consumed_len`. W każdym kroku sprawdzany jest warunek kompletności: **`if (self->rx_consumed_len == self->rx_total_len)`**. Po jego spełnieniu wywoływany jest dyspozytor `sys_mqtt_client_dispatch_packet()` oraz następuje reset `self->parser_state = SYS_MQTT_PARSER_READ_TYPE`.

### C. Algorytm Variable Byte Integer (MQTT 3.1.1)

Format kodowania długości wykorzystuje 7 młodszych bitów każdego bajtu do zapisu liczby, a 8. bit (najstarszy) jako flagę kontynuacji:

$$\text{Remaining Length} = \sum_{i=0}^{n-1} (\text{byte}_i \ \& \ 0\text{x}7\text{F}) \times 128^i \quad (n \le 4)$$

- **Zakresy:**
  - $0 \dots 127$ (0x7F) $\rightarrow$ 1 bajt
  - $128 \dots 16\,383$ $\rightarrow$ 2 bajty
  - $16\,384 \dots 2\,097\,151$ $\rightarrow$ 3 bajty
  - $2\,097\,152 \dots 268\,435\,455$ $\rightarrow$ 4 bajty

---

## 6. Strategia testów (TDD w `test_host/`)

Dzięki jednokierunkowej hierarchii zależności (bezstanowy koder `sys_mqtt_codec.h` nie zależy od `sys_mqtt_client.h` ani muteksów) oraz przenośności biblioteki błędów (`components/core/errors/host/`), testy jednostkowe uruchamiane są w ramach projektowego frameworka hostowego **`test_host/`** (`Unity` + `host_mocks.h`):

### Poziom 1: Testy jednostkowe kodera i dekodera protokołu (`test_mqtt_codec.c` – ZERO atrap sieciowych/klienta)
Czyste testy deterministyczne sprawdzające formatowanie i parsowanie bajtów protokołu przy wykorzystaniu prawdziwej biblioteki `errors` (wraz z asercją `TEST_ASSERT_ERR_TAG` oraz `ASSERT_POOL_FULL()` weryfikującą brak wycieków bloków błędów):
1. **Algorytm Variable Byte Integer (Remaining Length):**
   - Testy parametryzowane dla wartości granicznych: `0`, `1`, `127` (1 bajt), `128`, `16383` (2 bajty), `16384`, `2097151` (3 bajty), `2097152`, `268435455` (4 bajty).
   - Test dekodowania uszkodzonego nagłówka (5 kolejnych bajtów z bitem `0x80`) $\rightarrow$ `TEST_ASSERT_ERR_TAG(ERR_MQTT_PROTOCOL, err)`.
2. **Serializery pakietów wyjściowych (Frame Builders):**
   - `sys_mqtt_build_connect`: weryfikacja struktury nagłówka protokołu (`"MQTT"`, poziom 4, bity flag sesji, czas Keep-Alive w Big-Endian, długość i treść Client ID) oraz `err == NULL`.
   - `sys_mqtt_build_publish` (QoS 0): sprawdzenie braku pola Packet Identifier i poprawności flag nagłówka stałego (`0x30`).
   - `sys_mqtt_build_publish` (QoS 1, RETAIN): sprawdzenie obecności 2-bajtowego `msg_id` oraz bitów nagłówka (`0x33`).
   - `sys_mqtt_build_subscribe` i `unsubscribe`: sprawdzenie kodowania tematu z 2-bajtowym prefiksem długości i bajtem żądanego QoS.
   - `sys_mqtt_build_pingreq` i `disconnect`: sprawdzenie stałych 2-bajtowych sekwencji (`0xC0, 0x00` oraz `0xE0, 0x00`).
   - **Testy ochrony bufora:** przekazanie `buf_sz` mniejszego niż wymagany rozmiar pakietu $\rightarrow$ `TEST_ASSERT_ERR_TAG(ERR_MQTT_BUFFER_FULL, err)` i brak zapisu poza buforem.
3. **Identyfikacja typu i deserializery pakietów wejściowych (Zero-Copy):**
   - `sys_mqtt_get_packet_type`: poprawne rozpoznanie typów dla `0x30..0x3F` (`SYS_MQTT_PKT_PUBLISH`), `0x20` (`CONNACK`), `0x90` (`SUBACK`), `0xD0` (`PINGRESP`) oraz `TEST_ASSERT_ERR_TAG(ERR_MQTT_PROTOCOL, err)` dla wartości zabronionych (`0x00`, `0xF0`).
   - `sys_mqtt_parse_connack`: odczytanie kodu powrotu (0x00 sukces, 0x05 błąd autoryzacji) oraz flagi Session Present.
   - `sys_mqtt_parse_publish`: sprawdzenie czy wskaźniki `*out_topic` i `*out_payload` wskazują dokładnie na dane w przekazanym buforze oraz wyodrębnienie `msg_id` dla QoS 1.
   - `sys_mqtt_parse_suback` i `puback`: weryfikacja `msg_id` i kodów powrotu.

### Poziom 2: Testy orkiestracji klienta i maszyny stanów (`test_mqtt_client.c` z mockiem transportu)
1. **Streaming Parser (`sys_mqtt_client_parser_feed`) i odporność na fragmentację TCP:**
   - Wstrzykiwanie ramki `PUBLISH` podzielonej na pojedyncze bajty (1 bajt na wywołanie `parser_feed` / `receive`).
   - Wstrzykiwanie pakietu 2-bajtowego `PINGRESP` (`remaining_len == 0`) i weryfikacja natychmiastowego przejścia `READ_LENGTH` $\rightarrow$ `READ_TYPE`.
   - Wstrzykiwanie dwóch sklejonych pakietów w jednej porcji TCP (`SUBACK` + `PUBLISH`).
   - Odrzucenie ramki przekraczającej 640 B z błędem `ERR_MQTT_BUFFER_FULL` i brakiem wycieku z puli błędów (`ASSERT_POOL_FULL()`).
2. **Powiadomienia asynchroniczne i Dyspozytor (`sys_mqtt_client_dispatch_packet`):**
   - Weryfikacja wywołania `subscribe_cb`, `publish_cb` oraz `message_cb` po nadejściu kompletnych pakietów.
   - Weryfikacja zwracania `ERR_MQTT_CONNECT_FAIL` dla odrzuconego `CONNACK` i `ERR_MQTT_SUB_FAIL` dla kodu `0x80` w `SUBACK`.
3. **Nadzorowanie Keep-Alive:**
   - Symulacja upływu czasu (`host_time_set()` w `host_mocks.h`) $\rightarrow$ weryfikacja wysyłki `PINGREQ`.
   - Symulacja braku odpowiedzi `PINGRESP` $\rightarrow$ zwrot `ERR_MQTT_TIMEOUT` oraz przejście w stan `SYS_MQTT_STATE_ERROR`.

### Wykorzystywane atrapy (Mocks dla Poziomu 2):
- **Mock Transportu (`mock_transport`):** Pamięciowa kolejka FIFO symulująca gniazdo TCP (wstrzykiwanie i przechwytywanie bajtów).
- **Stuby platformowe `test_host/` (`host_mocks.h`):** Kontrola zegara systemowego (`host_time_set`), muteksu oraz wyciszanie/przechwytywanie logów.

---

## 7. Zakres zadania dla implementacji (Kolejność prac)

1. **Krok 1 (Bezstanowy koder/dekoder `sys_mqtt_codec.c`):**
   - Implementacja `sys_mqtt_encode_remaining_length` oraz `sys_mqtt_decode_remaining_length` z zwracaniem `err_h`.
   - Implementacja builderów: `sys_mqtt_build_connect`, `publish`, `subscribe`, `unsubscribe`, `pingreq`, `disconnect`.
   - Implementacja parserów: `sys_mqtt_get_packet_type`, `sys_mqtt_parse_connack`, `publish`, `suback`, `puback`.
   - Pokrycie testami jednostkowymi Poziomu 1 (`test_mqtt_codec.c`).
2. **Krok 2 (Cykl życia i konfiguracja `sys_mqtt_client.c`):**
   - Implementacja `sys_mqtt_client_init` (tworzenie muteksu FreeRTOS, obsługa `ERR_MQTT_NO_MEM`) oraz `sys_mqtt_client_deinit`.
   - Implementacja funkcji dostępowych (settery i gettery callbacków, stanu i parametrów Keep-Alive).
3. **Krok 3 (Ścieżka nadawcza z ochroną muteksem):**
   - Implementacja `sys_mqtt_client_connect`, `sys_mqtt_client_disconnect`.
   - Implementacja `sys_mqtt_client_publish_ex` i `sys_mqtt_client_publish` z `ERR_TRY(sys_mqtt_build_publish(...))`, ochroną muteksem i inkrementacją `packet_id_counter`.
   - Implementacja `sys_mqtt_client_subscribe` oraz `sys_mqtt_client_unsubscribe`.
4. **Krok 4 (Streaming Parser i dyspozytor `dispatch_packet`):**
   - Implementacja maszyny stanów parsera strumieniowego (`sys_mqtt_client_parser_feed`).
   - Implementacja `sys_mqtt_client_dispatch_packet()` wykorzystującego parsery z `sys_mqtt_codec.h`, zwracającego szczegółowe błędy `err_h` oraz wywołującego callbacki (`message_cb`, `subscribe_cb`, `publish_cb`).
5. **Krok 5 (Integracja pętli wykonawczej `yield`):**
   - Implementacja `sys_mqtt_client_yield` integrującej nieblokujący odbiór przez `transport_ops->receive`, parser strumieniowy oraz wysyłkę `PINGREQ`.

---

## 8. Uzasadnienie decyzji projektowych

| Wybrane rozwiązanie | Odrzucona alternatywa | Dlaczego wybrano to rozwiązanie? |
| :--- | :--- | :--- |
| **Natywny model błędów `MUST_USE err_h` w kliencie i kodeku** | Zwracanie kodów `int` (`0` / `-1`) tylko dla klienta | **Spójność RunIT i zachowanie przyczyny źródłowej:** Klient wykrywa konkretne przyczyny awarii (`ERR_MQTT_CONNECT_FAIL`, `ERR_MQTT_SUB_FAIL`, `ERR_MQTT_MUTEX_TIMEOUT`, `ERR_MQTT_PROTOCOL`). Zwracanie `-1` gubiło kontekst, a `core/errors` działa również na PC. |
| **Użycie `typedef` z sufiksem `_t` dla struktur i enumów** | Jawne pisanie `struct ...` / `enum ...` w każdym miejscu | **Ergonomia i standard RunIT:** Skraca sygnatury funkcji (`sys_mqtt_client_t*`, `sys_mqtt_qos_t`) i zachowuje spójność z resztą systemu (`sys_data_provider_t`, `cmd_in_t`). |
| **Wydzielony interfejs kodera protokołu (`sys_mqtt_codec.h`)** | Ukryte funkcje `static` wewnątrz `sys_mqtt_client.c` | **Zasada testowalności (TDD) i Single Responsibility:** Funkcje budowania i dekodowania pakietów to czysta matematyka i operacje na buforach. Ich upublicznienie w dedykowanym nagłówku pozwala na ich 100% przetestowanie na PC bez potrzeby uruchamiania RTOS czy atrap sieciowych. |
| **Zasada Zero-Copy w parserze (`sys_mqtt_parse_publish`)** | Kopiowanie tematu i ładunku do nowych buforów pośrednich | **Wydajność pamięciowa w mikrokontrolerach:** Parser zwraca wskaźniki bezpośrednio do wnętrza bufora `rx_buffer`, eliminując zbędne cykle procesora i narzut RAM. |
| **Virtual API (`sys_mqtt_transport_ops_t`)** | Bezpośrednie wywołania gniazd BSD / LwIP (`send()`, `recv()`) wewnątrz klienta | **SOLID / Dependency Inversion:** Klient protokołu staje się w 100% niezależny od medium. Może działać po Wi-Fi, Ethernet, GSM, a w testach PC komunikować się przez bufor w pamięci RAM. |
| **Streaming Parser (Dekoder strumieniowy)** | Oczekiwanie na odebranie całego pakietu jednym wywołaniem `recv()` | **Specyfika TCP:** TCP nie gwarantuje granic ramek. Pakiety mogą być pofragmentowane na poziomie MTU lub sklejone. Maszyna stanów gwarantuje niezawodny odbiór w każdych warunkach sieciowych. |
| **Dedykowany muteks nadawczy FreeRTOS** | Jeden globalny muteks obejmujący całą bibliotekę (wraz z `receive()`) | **Unikanie blokowania i zakleszczeń:** Odbiór danych w pętli `yield` może czekać na dane w gnieździe. Zablokowanie muteksu na czas odbioru uniemożliwiłoby wysyłanie pakietów przez inne wątki. |
| **Wywoływanie callbacków poza muteksem** | Wywoływanie callbacków wewnątrz sekcji krytycznej | **Unikanie Deadlocków:** Użytkownik wewnątrz callbacka (np. `on_publish` czy `on_message`) może chcieć natychmiast wysłać odpowiedź przez `publish()`. Gdyby muteks był trzymany, doszłoby do natychmiastowego zakleszczenia. |
| **Podejście A: Dedykowane wskaźniki callbacków** | Pojedyncza kolejka zdarzeń ESP Event Loop (`esp_event`) | **Lekkość i przenośność:** Podejście A nie wymaga alokowania kolejek zdarzeń ani narzutu systemowego ESP-IDF, zachowując bezpośrednie, szybkie wywołania w czystym C z minimalnym zużyciem pamięci RAM. |

---

## 9. Plan integracji z systemem

Integracja modułu `sys_mqtt_client` w architekturze RunIT polega na powiązaniu go z adapterem sprzętowym `sys_wifi` za pośrednictwem modułu mediacyjnego `sys_mqtt_provider`:

```c
// ============================================================================
// Przykład integracji w mediatorze (sys_mqtt_provider.c)
// ============================================================================

// 1. Adapter funkcji transportowych (pomost pomiędzy Wi-Fi a interfejsem MQTT)
static int wifi_transport_send(void *ctx, const uint8_t *data, size_t len)
{
    sys_wifi_t *wifi = (sys_wifi_t *)ctx;
    return sys_wifi_send(wifi, data, len);
}

static int wifi_transport_receive(void *ctx, uint8_t *buf, size_t max_len)
{
    sys_wifi_t *wifi = (sys_wifi_t *)ctx;
    return sys_wifi_receive(wifi, buf, max_len);
}

static const sys_mqtt_transport_ops_t s_wifi_transport_ops = {
    .send = wifi_transport_send,
    .receive = wifi_transport_receive
};

// 2. Inicjalizacja i rejestracja w mediatorze (z wykorzystaniem ERR_TRY)
MUST_USE err_h init_mqtt_subsystem(sys_wifi_t *wifi, sys_mqtt_client_t *mqtt)
{
    // A. Inicjalizacja klienta z wstrzyknięciem operacji Wi-Fi
    ERR_TRY(sys_mqtt_client_init(mqtt, &s_wifi_transport_ops, wifi, "runit_esp32_node"));
    
    // B. Rejestracja callbacków (Podejście A)
    ERR_TRY(sys_mqtt_client_set_message_callback(mqtt, sys_mqtt_provider_on_message, NULL));
    ERR_TRY(sys_mqtt_client_set_subscribe_callback(mqtt, sys_mqtt_provider_on_subscribe));
    ERR_TRY(sys_mqtt_client_set_publish_callback(mqtt, sys_mqtt_provider_on_publish));

    // C. Połączenie z brokerem
    ERR_TRY(sys_mqtt_client_connect(mqtt, "192.168.1.100", 1883));
    return NULL;
}

// 3. Pętla robocza zadania FreeRTOS (mqtt_worker_task)
void mqtt_worker_task(void *pvParameters)
{
    sys_mqtt_client_t *mqtt = (sys_mqtt_client_t *)pvParameters;

    while (1) {
        // A. Opróżnianie kolejek nadawczych providera (wysyłka przez sys_mqtt_client_publish)
        drain_urgent_queue(mqtt);
        drain_tx_queue(mqtt);

        // B. Cykliczny odbiór danych, parser, dyspozytor i obsługa Keep-Alive
        err_h err = sys_mqtt_client_yield(mqtt);
        if (err != NULL) {
            // Na końcu ścieżki w pętli zadania błąd jest raportowany i zwalniany!
            err_report(err);
            handle_reconnect();
        }

        // C. Krótkie uśpienie zadania RTOS
        vTaskDelay(pdMS_TO_TICKS(10));
    }
}
```
