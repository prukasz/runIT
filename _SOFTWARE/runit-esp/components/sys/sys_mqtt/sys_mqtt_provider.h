/**
 * @file sys_mqtt_provider.h
 * @brief Publiczny interfejs mediatora MQTT i sterownika dostawców danych sys_data_provider.
 */
#ifndef SYS_MQTT_PROVIDER_H
#define SYS_MQTT_PROVIDER_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "sdkconfig.h"
#include "sys_data_provider_driver.h"
#include "sys_mqtt_client.h"
#include "sys_mqtt_errors.h"
#include "sys_wifi.h"

#ifdef __cplusplus
extern "C" {
#endif

/** @brief Maksymalna długość tematu publikacji lub subskrypcji (łącznie z bajtem NUL). */
#define SYS_MQTT_PROVIDER_TOPIC_MAX 64u

/** @brief Maksymalna długość nazwy lub adresu hosta brokera (łącznie z bajtem NUL). */
#define SYS_MQTT_PROVIDER_HOST_MAX 64u

/** @brief Flagi konfiguracji providera MQTT (pole `flags` w sys_mqtt_provider_cfg_t). */
//#ref-defines provider_mqtt_flag @alias MQTT provider flags @prefix PROVIDER_MQTT_
#define PROVIDER_MQTT_FRAMED (1u << 0)  //@alias Framed @description Carries framed runIT session packets; else raw bytes

/** @brief Własne operacje providera MQTT (wywoływane przez router PROVIDER, op = 0xFFxx). */
#define MQTT_PROV_OP_PUB_TOPIC SYS_DATA_PROVIDER_OWN_OP(0x01u)
#define MQTT_PROV_OP_SUB_TOPIC SYS_DATA_PROVIDER_OWN_OP(0x02u)

/** @brief Spakowana konfiguracja CREATE (130 B) dla sterownika SYS_DATA_PROVIDER_TYPE_MQTT. */
typedef struct __attribute__((packed)) {
    char pub_topic[SYS_MQTT_PROVIDER_TOPIC_MAX]; /**< Temat publikacji TX (NUL-ended, "" = brak TX). */
    char sub_topic[SYS_MQTT_PROVIDER_TOPIC_MAX]; /**< Temat subskrypcji RX (NUL-ended, "" = brak RX). */
    uint8_t flags;                               /**< PROVIDER_MQTT_FRAMED (sesja) lub 0 (surowy). */
    uint8_t rx_flags;                            /**< Flagi CMD_SEND_* dla ramek RX (np. CMD_SEND_NOWAIT). */
} sys_mqtt_provider_cfg_t;

_Static_assert(sizeof(sys_mqtt_provider_cfg_t) == 130u, "sys_mqtt_provider CREATE cfg");

/** @brief Ramka odczytu/zapisu tematu w operacjach własnych providera MQTT (64 B). */
typedef struct __attribute__((packed)) {
    char topic[SYS_MQTT_PROVIDER_TOPIC_MAX]; /**< Nazwa tematu zakończona NUL ("" wyłącza kierunek). */
} sys_mqtt_topic_t;

_Static_assert(sizeof(sys_mqtt_topic_t) == SYS_MQTT_PROVIDER_TOPIC_MAX, "sys_mqtt_topic_t wire size");

/**
 * @brief Inicjalizuje singleton mediatora MQTT, tworzy zasoby FreeRTOS i rejestruje callbacki.
 *
 * @param wifi        Wskaźnik na zainicjalizowaną instancję modułu Wi-Fi.
 * @param mqtt        Wskaźnik na zainicjalizowaną instancję klienta MQTT.
 * @param broker_host Adres lub nazwa hosta brokera (niepusty, krótszy niż
 *                    SYS_MQTT_PROVIDER_HOST_MAX).
 * @param broker_port Port TCP brokera (musi być różny od 0).
 * @return NULL w przypadku sukcesu, ERR_MQTT_BAD_ARG dla błędnych argumentów lub ERR_MQTT_NO_MEM
 *         przy braku pamięci na muteks, bufory kołowe lub wątek roboczy.
 */
err_h sys_mqtt_provider_init(sys_wifi_t *wifi, sys_mqtt_client_t *mqtt, const char *broker_host,
                             uint16_t broker_port);

/**
 * @brief Zatrzymuje wątek roboczy, rozłącza sesję MQTT, usuwa aktywnych dostawców i zwalnia zasoby.
 *
 * @return NULL w przypadku sukcesu lub kod błędu w razie niepowodzenia operacji sprzątania.
 */
err_h sys_mqtt_provider_deinit(void);

/**
 * @brief Zwraca tabelę operacji transportowych delegującą wysyłkę i odbiór do sys_wifi.
 *
 * @return Stały wskaźnik na strukturę sys_mqtt_transport_ops_t.
 */
const sys_mqtt_transport_ops_t *sys_mqtt_provider_get_transport_ops(void);

/**
 * @brief Aktualizuje adres hosta i port brokera MQTT w działającym mediatorze.
 */
MUST_USE err_h sys_mqtt_provider_set_broker(const char *broker_host, uint16_t broker_port);

/**
 * @brief Odczytuje skonfigurowany adres hosta i port brokera MQTT.
 */
MUST_USE err_h sys_mqtt_provider_get_broker(char *host_buf, size_t max_len, uint16_t *out_port);

/**
 * @brief Włącza i natychmiast wyzwala cykl połączenia Wi-Fi -> TCP -> MQTT.
 */
MUST_USE err_h sys_mqtt_provider_connect(void);

/**
 * @brief Rozłącza aktywną sesję MQTT, zamyka gniazdo TCP i wstrzymuje automatyczny reconnect.
 */
MUST_USE err_h sys_mqtt_provider_disconnect(void);

/**
 * @brief Zwraca wskaźnik na instancję klienta MQTT powiązaną z mediatorem (lub NULL).
 */
sys_mqtt_client_t *sys_mqtt_provider_get_client(void);

/**
 * @brief Tworzy i rejestruje w sys_data_provider nowego dostawcę MQTT z puli statycznej.
 *
 * @param pub_topic Temat publikacji TX ("" oznacza brak wysyłki).
 * @param sub_topic Temat subskrypcji RX ("" oznacza brak odbioru).
 * @param id        Unikalny identyfikator dostawcy w rejestrze sys_data_provider.
 * @return NULL w przypadku sukcesu lub kod błędu (ERR_MQTT_BAD_ARG, ERR_MQTT_TOPIC_TOO_LONG,
 *         ERR_MQTT_PROVIDER_EXISTS, ERR_MQTT_PROVIDER_FULL albo błąd z sys_data_provider_create_runtime()).
 */
err_h sys_mqtt_provider_create(const char *pub_topic, const char *sub_topic, uint8_t id);

/**
 * @brief Wyrejestrowuje i zwalnia dostawcę MQTT o podanym identyfikatorze.
 *
 * @param id Identyfikator usuwanego dostawcy.
 * @return NULL w przypadku sukcesu lub kod błędu z sys_data_provider_remove_runtime()
 *         (np. ERR_PROV_NOT_FOUND, ERR_PROV_SYSTEM).
 */
err_h sys_mqtt_provider_destroy(uint8_t id);

/**
 * @brief Aktualizuje stan połączenia mediatora i propaguje bit UP do aktywnych dostawców.
 *
 * @param online true gdy sesja MQTT jest aktywna, false po rozłączeniu.
 */
void sys_mqtt_provider_set_connection_state(bool online);

/**
 * @brief Zwraca informację, czy sesja mediatora MQTT jest obecnie aktywna (online).
 *
 * @return true gdy mediator jest w stanie online, false w przeciwnym razie.
 */
bool sys_mqtt_provider_is_online(void);

/**
 * @brief Wykonuje jedną iterację maszyny stanów połączenia i opróżniania kolejek TX mediatora.
 */
void sys_mqtt_provider_step(void);

/**
 * @brief Funkcja nadawcza sterownika sys_data_provider kolejkująca ramkę w buforze TX lub URGENT.
 *
 * @param self  Wskaźnik na strukturę dostawcy danych.
 * @param data  Wskaźnik na ramkę danych do wysłania.
 * @param len   Długość ramki w bajtach (1..SYS_MQTT_MAX_MSG_SIZE).
 * @param flags Flagi wysyłki (CMD_SEND_URGENT, CMD_SEND_NOWAIT lub 0).
 * @return NULL w przypadku sukcesu, ERR_MQTT_BAD_ARG dla błędnych argumentów, ERR_MQTT_BUFFER_FULL
 *         gdy ramka przekracza limit lub ERR_BUSY przy braku miejsca w buforze kołowym.
 */
err_h sys_mqtt_tx_f(sys_data_provider_t *self, const uint8_t *data, uint32_t len, uint8_t flags);

/**
 * @brief Callback Obserwatora MQTT kierujący odebrany ładunek PUBLISH do pasującego dostawcy.
 *
 * @param ctx         Kontekst przekazany przy rejestracji callbacku.
 * @param topic       Nazwa tematu odebranej wiadomości.
 * @param payload     Wskaźnik na ładunek wiadomości.
 * @param payload_len Długość ładunku w bajtach.
 */
void sys_mqtt_provider_on_message(void *ctx, const char *topic, const uint8_t *payload,
                                  size_t payload_len);

/**
 * @brief Callback Obserwatora MQTT obsługujący potwierdzenie lub odmowę SUBACK.
 */
void sys_mqtt_provider_on_subscribe(sys_mqtt_client_t *client, uint16_t msg_id, uint8_t return_code,
                                    void *user_ctx);

/**
 * @brief Callback Obserwatora MQTT obsługujący potwierdzenie publikacji PUBACK.
 */
void sys_mqtt_provider_on_publish(sys_mqtt_client_t *client, uint16_t msg_id, void *user_ctx);

/**
 * @brief Callback Obserwatora MQTT obsługujący potwierdzenie wyrejestrowania UNSUBACK.
 */
void sys_mqtt_provider_on_unsubscribe(sys_mqtt_client_t *client, uint16_t msg_id, void *user_ctx);

/**
 * @brief Zmienia temat publikacji TX dla istniejącego dostawcy MQTT.
 */
MUST_USE err_h sys_mqtt_provider_change_topic_pub(uint8_t id, const char *topic);

/**
 * @brief Zmienia temat subskrypcji RX dla istniejącego dostawcy MQTT i aktualizuje subskrypcję.
 */
err_h sys_mqtt_provider_change_topic_sub(uint8_t id, const char *topic);

/**
 * @brief Kopiuje aktualny temat publikacji TX dostawcy do bufora wyjściowego.
 */
err_h sys_mqtt_provider_get_topic_pub(uint8_t id, char *buf, size_t max_len);

/**
 * @brief Kopiuje aktualny temat subskrypcji RX dostawcy do bufora wyjściowego.
 */
err_h sys_mqtt_provider_get_topic_sub(uint8_t id, char *buf, size_t max_len);

#ifdef __cplusplus
}
#endif

#endif /* SYS_MQTT_PROVIDER_H */
