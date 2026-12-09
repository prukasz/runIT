/**
 * @file sys_mqtt_client.h
 * @brief Publiczny interfejs niezależnego klienta MQTT 3.1.1.
 */
#ifndef SYS_MQTT_CLIENT_H
#define SYS_MQTT_CLIENT_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "freertos/FreeRTOS.h"
#include "freertos/semphr.h"

#include "sys_mqtt_errors.h"
#include "sys_mqtt_codec.h"

/** @brief Maksymalna długość identyfikatora klienta MQTT (łącznie z bajtem NUL). */
#define SYS_MQTT_CLIENT_ID_MAX 32u

/** @brief Maksymalna długość nazwy użytkownika MQTT (łącznie z bajtem NUL). */
#define SYS_MQTT_CLIENT_USER_MAX 32u

/** @brief Maksymalna długość hasła MQTT (łącznie z bajtem NUL). */
#define SYS_MQTT_CLIENT_PASS_MAX 64u

/** @brief Domyślny interwał Keep-Alive w sekundach. */
#define SYS_MQTT_DEFAULT_KEEPALIVE_S 60u

/** @brief Maksymalny rozmiar ładunku wiadomości MQTT w bajtach. */
#define SYS_MQTT_MAX_MSG_SIZE 512u

/** @brief Rozmiar buforów roboczych TX i RX klienta MQTT w bajtach. */
#define SYS_MQTT_CLIENT_BUFFER_SIZE 640u

/**
 * @brief Stany maszyny stanów połączenia klienta MQTT.
 */
//#ref-enum @alias MQTT client state
typedef enum sys_mqtt_client_state {
    SYS_MQTT_STATE_DISCONNECTED = 0, //@alias Disconnected @description Client disconnected from broker
    SYS_MQTT_STATE_CONNECTING,       //@alias Connecting @description CONNECT sent, waiting for CONNACK
    SYS_MQTT_STATE_CONNECTED,        //@alias Connected @description Active MQTT session
    SYS_MQTT_STATE_ERROR             //@alias Error @description Connection, transport, or keep-alive error
} sys_mqtt_client_state_t;

/**
 * @brief Stany strumieniowego dekodera ramek MQTT.
 */
typedef enum sys_mqtt_parser_state {
    SYS_MQTT_PARSER_READ_TYPE = 0, /**< Oczekiwanie na pierwszy bajt nagłówka stałego. */
    SYS_MQTT_PARSER_READ_LENGTH,   /**< Dekodowanie 1..4 bajtów Remaining Length. */
    SYS_MQTT_PARSER_READ_PAYLOAD,  /**< Akumulacja ładunku do skompletowania ramki. */
    SYS_MQTT_PARSER_SKIP           /**< Ramka dłuższa niż rx_buffer: rx_remaining_len bajtów pomijanych. */
} sys_mqtt_parser_state_t;

/**
 * @brief Wstrzykiwany interfejs warstwy transportowej klienta MQTT.
 */
typedef struct sys_mqtt_transport_ops {
    int (*send)(void *context, const uint8_t *data, size_t len); /**< Wysyłanie bajtów. */
    int (*receive)(void *context, uint8_t *buf, size_t max_len); /**< Odbiór bajtów. */
} sys_mqtt_transport_ops_t;

/** @brief Zapowiedź typu instancji klienta MQTT. */
typedef struct sys_mqtt_client sys_mqtt_client_t;

/** @brief Callback odbioru wiadomości PUBLISH: temat (`topic_len` bajtów, bez NUL) i dane wprost z bufora odbioru. */
typedef void (*sys_mqtt_message_callback_t)(void *ctx, const char *topic, size_t topic_len, const uint8_t *payload,
                                            size_t payload_len);

/** @brief Callback potwierdzenia subskrypcji SUBACK. */
typedef void (*sys_mqtt_subscribe_callback_t)(sys_mqtt_client_t *client, uint16_t msg_id,
                                              uint8_t return_code, void *user_ctx);

/** @brief Callback potwierdzenia publikacji (PUBACK dla QoS 1 lub wysłanie dla QoS 0). */
typedef void (*sys_mqtt_publish_callback_t)(sys_mqtt_client_t *client, uint16_t msg_id,
                                            void *user_ctx);

/** @brief Callback potwierdzenia odsubskrybowania UNSUBACK. */
typedef void (*sys_mqtt_unsubscribe_callback_t)(sys_mqtt_client_t *client, uint16_t msg_id,
                                                void *user_ctx);

/**
 * @brief Struktura instancji klienta MQTT.
 */
struct sys_mqtt_client {
    const sys_mqtt_transport_ops_t *transport_ops; /**< Operacje transportowe send/receive. */
    void *transport_ctx;                           /**< Kontekst warstwy transportowej. */

    sys_mqtt_client_state_t state;          /**< Aktualny stan połączenia klienta. */
    uint16_t packet_id_counter;             /**< Licznik identyfikatorów pakietów MQTT. */
    char client_id[SYS_MQTT_CLIENT_ID_MAX]; /**< Identyfikator klienta (zakończony NUL). */
    char username[SYS_MQTT_CLIENT_USER_MAX]; /**< Nazwa użytkownika brokera (pusta: brak). */
    char password[SYS_MQTT_CLIENT_PASS_MAX]; /**< Hasło brokera (puste: brak). */
    uint16_t keepalive_sec;                 /**< Interwał Keep-Alive w sekundach. */
    uint32_t last_activity_time_ms;         /**< Znacznik czasu ostatniej aktywności [ms]. */
    bool ping_outstanding;                  /**< Czy oczekujemy na odpowiedź PINGRESP. */

    sys_mqtt_parser_state_t parser_state; /**< Aktualny stan dekodera strumieniowego. */
    size_t rx_total_len;                  /**< Całkowita długość aktualnej ramki RX. */
    size_t rx_consumed_len;               /**< Liczba bajtów zgromadzonych w rx_buffer. */
    size_t rx_remaining_len;              /**< Zdekodowana wartość Remaining Length. */

    sys_mqtt_message_callback_t message_cb;         /**< Callback odebranej wiadomości PUBLISH. */
    sys_mqtt_subscribe_callback_t subscribe_cb;     /**< Callback potwierdzenia SUBACK. */
    sys_mqtt_publish_callback_t publish_cb;         /**< Callback potwierdzenia publikacji. */
    sys_mqtt_unsubscribe_callback_t unsubscribe_cb; /**< Callback potwierdzenia UNSUBACK. */
    void *user_ctx;                                 /**< Kontekst użytkownika dla callbacków. */

    SemaphoreHandle_t mutex; /**< Muteks FreeRTOS chroniący ścieżkę nadawczą. */

    uint8_t tx_buffer[SYS_MQTT_CLIENT_BUFFER_SIZE]; /**< Bufor roboczy nadawania. */
    uint8_t rx_buffer[SYS_MQTT_CLIENT_BUFFER_SIZE]; /**< Bufor roboczy odbioru. */
};

/**
 * @brief Inicjalizuje instancję klienta MQTT, ustawia domyślne parametry i tworzy muteks.
 * @param self          Wskaźnik na strukturę klienta do zainicjalizowania.
 * @param transport_ops Wskaźnik na kompletną tabelę operacji transportowych (send i receive).
 * @param transport_ctx Kontekst przekazywany do operacji transportowych.
 * @param client_id     Identyfikator klienta (niepusty, długość < SYS_MQTT_CLIENT_ID_MAX).
 * @return NULL w przypadku sukcesu, ERR_MQTT_BAD_ARG dla błędnych argumentów,
 *         ERR_MQTT_NO_MEM gdy utworzenie muteksu FreeRTOS się nie powiodło.
 */
err_h sys_mqtt_client_init(sys_mqtt_client_t *self, const sys_mqtt_transport_ops_t *transport_ops,
                           void *transport_ctx, const char *client_id);

/**
 * @brief Deinicjalizuje instancję klienta MQTT, opcjonalnie wysyła DISCONNECT i zwalnia muteks.
 * @param self Wskaźnik na instancję klienta MQTT.
 * @return NULL w przypadku sukcesu lub ERR_MQTT_BAD_ARG gdy @p self == NULL.
 */
err_h sys_mqtt_client_deinit(sys_mqtt_client_t *self);

/**
 * @brief Podmienia warstwę transportową i jej kontekst w instancji klienta MQTT.
 * @param self          Wskaźnik na instancję klienta MQTT.
 * @param transport_ops Wskaźnik na kompletną tabelę operacji transportowych (send i receive).
 * @param transport_ctx Kontekst przekazywany do operacji transportowych.
 * @return NULL w przypadku sukcesu lub ERR_MQTT_BAD_ARG dla nieprawidłowych argumentów.
 */
err_h sys_mqtt_client_set_transport(sys_mqtt_client_t *self,
                                    const sys_mqtt_transport_ops_t *transport_ops,
                                    void *transport_ctx);

/**
 * @brief Ustawia interwał Keep-Alive klienta MQTT (0 wyłącza mechanizm Keep-Alive).
 * @param self          Wskaźnik na instancję klienta MQTT.
 * @param keepalive_sec Nowy interwał Keep-Alive w sekundach.
 * @return NULL w przypadku sukcesu lub ERR_MQTT_BAD_ARG gdy @p self == NULL.
 */
err_h sys_mqtt_client_set_keepalive(sys_mqtt_client_t *self, uint16_t keepalive_sec);

/**
 * @brief Ustawia identyfikator klienta użyty przy następnym CONNECT.
 * @param self      Wskaźnik na instancję klienta MQTT.
 * @param client_id Identyfikator (niepusty, długość < SYS_MQTT_CLIENT_ID_MAX).
 * @return NULL w przypadku sukcesu, ERR_MQTT_BAD_ARG dla błędnych argumentów.
 */
err_h sys_mqtt_client_set_client_id(sys_mqtt_client_t *self, const char *client_id);

/**
 * @brief Ustawia nazwę użytkownika i hasło wysyłane w następnym CONNECT (puste: bez uwierzytelniania).
 * @param self     Wskaźnik na instancję klienta MQTT.
 * @param username Nazwa użytkownika (długość < SYS_MQTT_CLIENT_USER_MAX).
 * @param password Hasło (długość < SYS_MQTT_CLIENT_PASS_MAX).
 * @return NULL w przypadku sukcesu, ERR_MQTT_BAD_ARG dla błędnych argumentów.
 */
err_h sys_mqtt_client_set_credentials(sys_mqtt_client_t *self, const char *username, const char *password);

/**
 * @brief Zwraca nazwę użytkownika brokera (pusty napis: brak).
 * @param self Wskaźnik na instancję klienta MQTT.
 * @return Wskaźnik na napis albo NULL gdy @p self == NULL.
 */
const char *sys_mqtt_client_get_username(const sys_mqtt_client_t *self);

/**
 * @brief Zwraca bieżący stan połączenia klienta MQTT.
 * @param self Wskaźnik na instancję klienta MQTT (może być NULL).
 * @return Aktualny stan połączenia albo SYS_MQTT_STATE_DISCONNECTED gdy @p self == NULL.
 */
sys_mqtt_client_state_t sys_mqtt_client_get_state(const sys_mqtt_client_t *self);

/**
 * @brief Zwraca aktualnie skonfigurowany interwał Keep-Alive w sekundach.
 * @param self Wskaźnik na instancję klienta MQTT (może być NULL).
 * @return Wartość Keep-Alive w sekundach albo 0 gdy @p self == NULL.
 */
uint16_t sys_mqtt_client_get_keepalive(const sys_mqtt_client_t *self);

/**
 * @brief Sprawdza, czy klient MQTT znajduje się w stanie SYS_MQTT_STATE_CONNECTED.
 * @param self Wskaźnik na instancję klienta MQTT (może być NULL).
 * @return true gdy @p self != NULL i stan to SYS_MQTT_STATE_CONNECTED, w przeciwnym razie false.
 */
bool sys_mqtt_client_is_connected(const sys_mqtt_client_t *self);

/**
 * @brief Zwraca identyfikator klienta MQTT zapisany w instancji.
 * @param self Wskaźnik na instancję klienta MQTT (może być NULL).
 * @return Wskaźnik na napis client_id albo NULL gdy @p self == NULL.
 */
const char *sys_mqtt_client_get_client_id(const sys_mqtt_client_t *self);

/**
 * @brief Rejestruje (lub wyrejestrowuje przy @p cb == NULL) callback odbioru wiadomości PUBLISH.
 * @param self     Wskaźnik na instancję klienta MQTT.
 * @param cb       Funkcja zwrotna (może być NULL).
 * @param user_ctx Kontekst użytkownika przekazywany do callbacków.
 * @return NULL w przypadku sukcesu lub ERR_MQTT_BAD_ARG gdy @p self == NULL.
 */
err_h sys_mqtt_client_set_message_callback(sys_mqtt_client_t *self, sys_mqtt_message_callback_t cb,
                                           void *user_ctx);

/**
 * @brief Rejestruje (lub wyrejestrowuje przy @p cb == NULL) callback potwierdzenia SUBACK.
 * @param self Wskaźnik na instancję klienta MQTT.
 * @param cb   Funkcja zwrotna (może być NULL).
 * @return NULL w przypadku sukcesu lub ERR_MQTT_BAD_ARG gdy @p self == NULL.
 */
err_h sys_mqtt_client_set_subscribe_callback(sys_mqtt_client_t *self,
                                             sys_mqtt_subscribe_callback_t cb);

/**
 * @brief Rejestruje (lub wyrejestrowuje przy @p cb == NULL) callback potwierdzenia publikacji.
 * @param self Wskaźnik na instancję klienta MQTT.
 * @param cb   Funkcja zwrotna (może być NULL).
 * @return NULL w przypadku sukcesu lub ERR_MQTT_BAD_ARG gdy @p self == NULL.
 */
err_h sys_mqtt_client_set_publish_callback(sys_mqtt_client_t *self, sys_mqtt_publish_callback_t cb);

/**
 * @brief Rejestruje (lub wyrejestrowuje przy @p cb == NULL) callback potwierdzenia UNSUBACK.
 * @param self Wskaźnik na instancję klienta MQTT.
 * @param cb   Funkcja zwrotna (może być NULL).
 * @return NULL w przypadku sukcesu lub ERR_MQTT_BAD_ARG gdy @p self == NULL.
 */
err_h sys_mqtt_client_set_unsubscribe_callback(sys_mqtt_client_t *self,
                                               sys_mqtt_unsubscribe_callback_t cb);

/**
 * @brief Buduje i wysyła pakiet MQTT CONNECT pod ochroną muteksu nadawczego.
 * @param self Wskaźnik na instancję klienta MQTT.
 * @return NULL w przypadku sukcesu, ERR_MQTT_BAD_ARG gdy @p self == NULL,
 *         ERR_MQTT_MUTEX_TIMEOUT przy braku dostępu do muteksu, ERR_MQTT_TRANSPORT
 *         przy błędzie wysyłki lub błąd zwrócony przez kodek.
 */
err_h sys_mqtt_client_connect(sys_mqtt_client_t *self);

/**
 * @brief Wysyła pakiet MQTT DISCONNECT pod ochroną muteksu i przechodzi w stan DISCONNECTED.
 * @param self Wskaźnik na instancję klienta MQTT.
 * @return NULL w przypadku sukcesu (w tym gdy klient jest już rozłączony),
 *         ERR_MQTT_BAD_ARG gdy @p self == NULL, ERR_MQTT_MUTEX_TIMEOUT przy timeoutcie
 *         muteksu lub ERR_MQTT_TRANSPORT przy błędzie wysyłki.
 */
err_h sys_mqtt_client_disconnect(sys_mqtt_client_t *self);

/**
 * @brief Publikuje wiadomość MQTT na wskazanym temacie z domyślnym QoS 0 i retain = false.
 * @param self    Wskaźnik na instancję klienta MQTT.
 * @param topic   Nazwa tematu (niepusta, zakończona NUL).
 * @param payload Wskaźnik na ładunek wiadomości (może być NULL gdy @p len == 0).
 * @param len     Długość ładunku w bajtach (<= SYS_MQTT_MAX_MSG_SIZE).
 * @return NULL w przypadku sukcesu lub kod błędu z sys_mqtt_client_publish_ex().
 */
err_h sys_mqtt_client_publish(sys_mqtt_client_t *self, const char *topic, const uint8_t *payload,
                              size_t len);

/**
 * @brief Publikuje wiadomość MQTT z jawnym wyborem QoS, flagi retain i opcjonalnym zwrotem msg_id.
 * @param self       Wskaźnik na instancję klienta MQTT.
 * @param topic      Nazwa tematu (niepusta, zakończona NUL).
 * @param payload    Wskaźnik na ładunek wiadomości (może być NULL gdy @p len == 0).
 * @param len        Długość ładunku w bajtach (<= SYS_MQTT_MAX_MSG_SIZE).
 * @param qos        Poziom jakości usług (QoS 0/1/2).
 * @param retain     Flaga RETAIN.
 * @param out_msg_id Opcjonalne wyjście na przydzielony identyfikator pakietu (może być NULL).
 * @return NULL w przypadku sukcesu, ERR_MQTT_BAD_ARG, ERR_MQTT_NOT_CONNECTED,
 *         ERR_MQTT_BUFFER_FULL, ERR_MQTT_MUTEX_TIMEOUT lub ERR_MQTT_TRANSPORT.
 */
err_h sys_mqtt_client_publish_ex(sys_mqtt_client_t *self, const char *topic, const uint8_t *payload,
                                 size_t len, sys_mqtt_qos_t qos, bool retain, uint16_t *out_msg_id);

/**
 * @brief Wysyła pakiet SUBSCRIBE dla tematu i rejestruje callback odbioru wiadomości.
 * @param self       Wskaźnik na instancję klienta MQTT.
 * @param topic      Filtr tematu do zasubskrybowania.
 * @param cb         Callback wywoływany przy odbiorze wiadomości PUBLISH.
 * @param ctx        Kontekst użytkownika przekazywany do callbacków.
 * @param out_msg_id Opcjonalne wyjście na przydzielony identyfikator pakietu (może być NULL).
 * @return NULL w przypadku sukcesu, ERR_MQTT_BAD_ARG, ERR_MQTT_NOT_CONNECTED,
 *         ERR_MQTT_MUTEX_TIMEOUT lub ERR_MQTT_TRANSPORT.
 */
err_h sys_mqtt_client_subscribe(sys_mqtt_client_t *self, const char *topic,
                                sys_mqtt_message_callback_t cb, void *ctx, uint16_t *out_msg_id);

/**
 * @brief Wysyła pakiet UNSUBSCRIBE dla wskazanego tematu.
 * @param self       Wskaźnik na instancję klienta MQTT.
 * @param topic      Filtr tematu do wyrejestrowania.
 * @param out_msg_id Opcjonalne wyjście na przydzielony identyfikator pakietu (może być NULL).
 * @return NULL w przypadku sukcesu, ERR_MQTT_BAD_ARG, ERR_MQTT_NOT_CONNECTED,
 *         ERR_MQTT_MUTEX_TIMEOUT lub ERR_MQTT_TRANSPORT.
 */
err_h sys_mqtt_client_unsubscribe(sys_mqtt_client_t *self, const char *topic, uint16_t *out_msg_id);

/**
 * @brief Wykonuje cykl obsługi sieci i Keep-Alive (odbieranie bajtów, parser, PINGREQ/timeout).
 * @param self Wskaźnik na instancję klienta MQTT.
 * @return NULL w przypadku sukcesu, ERR_MQTT_BAD_ARG, ERR_MQTT_NOT_CONNECTED,
 *         ERR_MQTT_TIMEOUT, ERR_MQTT_TRANSPORT, ERR_MQTT_PROTOCOL
 *         lub błąd zwrócony przez dyspozytor pakietów; ramka dłuższa niż bufor RX jak w parser_feed.
 */
err_h sys_mqtt_client_yield(sys_mqtt_client_t *self);

/**
 * @brief Podaje porcję odebranych bajtów do strumieniowego parsera ramek MQTT.
 * @param self Wskaźnik na instancję klienta MQTT.
 * @param data Wskaźnik na bufor odebranych bajtów (może być NULL tylko gdy @p len == 0).
 * @param len  Liczba bajtów w @p data.
 * @return NULL w przypadku sukcesu, ERR_MQTT_BAD_ARG, ERR_MQTT_PROTOCOL
 *         lub błąd zwrócony przez sys_mqtt_client_dispatch_packet(). Ramka dłuższa niż bufor RX nie jest błędem
 *         zwróconym: zgłoszona (err_report, ERR_MQTT_RX_TOO_LONG) i pominięta, sesja trwa dalej.
 */
err_h sys_mqtt_client_parser_feed(sys_mqtt_client_t *self, const uint8_t *data, size_t len);

/**
 * @brief Dekoduje kompletną ramkę MQTT zgromadzoną w rx_buffer, aktualizuje stan i woła callbacki.
 * @param self Wskaźnik na instancję klienta MQTT.
 * @return NULL w przypadku sukcesu, ERR_MQTT_BAD_ARG, ERR_MQTT_PROTOCOL,
 *         ERR_MQTT_CONNECT_FAIL, ERR_MQTT_SUB_FAIL lub błąd wysyłki PUBACK.
 */
MUST_USE err_h sys_mqtt_client_dispatch_packet(sys_mqtt_client_t *self);

#endif /* SYS_MQTT_CLIENT_H */
