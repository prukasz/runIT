/**
 * @file sys_mqtt_codec.h
 * @brief Interfejs kodera i dekodera ramek MQTT 3.1.1.
 */
#ifndef SYS_MQTT_CODEC_H
#define SYS_MQTT_CODEC_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "sys_mqtt_errors.h"

/**
 * @brief Typy ramek sterujących MQTT 3.1.1 obsługiwane przez kodek.
 */
typedef enum sys_mqtt_packet_type {
    SYS_MQTT_PKT_CONNECT = 0x10,     /**< Ramka CONNECT. */
    SYS_MQTT_PKT_CONNACK = 0x20,     /**< Ramka CONNACK. */
    SYS_MQTT_PKT_PUBLISH = 0x30,     /**< Ramka PUBLISH. */
    SYS_MQTT_PKT_PUBACK = 0x40,      /**< Ramka PUBACK. */
    SYS_MQTT_PKT_SUBSCRIBE = 0x82,   /**< Ramka SUBSCRIBE. */
    SYS_MQTT_PKT_SUBACK = 0x90,      /**< Ramka SUBACK. */
    SYS_MQTT_PKT_UNSUBSCRIBE = 0xA2, /**< Ramka UNSUBSCRIBE. */
    SYS_MQTT_PKT_UNSUBACK = 0xB0,    /**< Ramka UNSUBACK. */
    SYS_MQTT_PKT_PINGREQ = 0xC0,     /**< Ramka PINGREQ. */
    SYS_MQTT_PKT_PINGRESP = 0xD0,    /**< Ramka PINGRESP. */
    SYS_MQTT_PKT_DISCONNECT = 0xE0   /**< Ramka DISCONNECT. */
} sys_mqtt_packet_type_t;

/**
 * @brief Poziomy jakości usług (QoS) w protokole MQTT 3.1.1.
 */
typedef enum sys_mqtt_qos {
    SYS_MQTT_QOS_0 = 0, /**< At most once (brak potwierdzenia). */
    SYS_MQTT_QOS_1 = 1, /**< At least once (potwierdzenie PUBACK). */
    SYS_MQTT_QOS_2 = 2  /**< Exactly once. */
} sys_mqtt_qos_t;

/**
 * @brief Koduje wartość remaining length w formacie zmiennej długości MQTT (1–4 bajty).
 * @param buf         Bufor wyjściowy na zakodowane bajty.
 * @param buf_sz      Maksymalna liczba bajtów do zapisania w @p buf.
 * @param length      Długość do zakodowania (0..268435455).
 * @param out_written Wyjście: liczba zapisanych bajtów.
 * @return NULL w przypadku sukcesu, ERR_MQTT_BAD_ARG dla nieprawidłowych wskaźników,
 *         ERR_MQTT_PROTOCOL gdy @p length > 268435455,
 *         ERR_MQTT_BUFFER_FULL gdy @p buf_sz jest niewystarczające.
 */
err_h sys_mqtt_codec_encode_remaining_length(uint8_t *buf, size_t buf_sz, size_t length,
                                             size_t *out_written);

/**
 * @brief Dekoduje wartość remaining length ze strumienia bajtów MQTT (1–4 bajty).
 * @param buf      Bufor wejściowy z zakodowaną wartością.
 * @param len      Długość bufora @p buf w bajtach.
 * @param out_len  Wyjście: zdekodowana długość.
 * @param consumed Wyjście: liczba odczytanych bajtów pola długości.
 * @return NULL w przypadku sukcesu, ERR_MQTT_BAD_ARG dla nieprawidłowych wskaźników,
 *         ERR_MQTT_PROTOCOL gdy pole jest niekompletne, niekanoniczne lub przekracza 4 bajty.
 */
err_h sys_mqtt_codec_decode_remaining_length(const uint8_t *buf, size_t len, size_t *out_len,
                                             size_t *consumed);

/**
 * @brief Buduje ramkę MQTT CONNECT w buforze wyjściowym.
 * @param buf           Bufor wyjściowy na sformatowaną ramkę.
 * @param buf_sz        Rozmiar bufora @p buf w bajtach.
 * @param client_id     Identyfikator klienta (zakończony NUL; pusty dozwolony przy clean_session).
 * @param username      Nazwa użytkownika (NULL lub pusta: brak uwierzytelniania).
 * @param password      Hasło (NULL lub puste: bez hasła; wysyłane tylko z nazwą użytkownika).
 * @param keepalive_s   Czas keep-alive w sekundach.
 * @param clean_session Flaga Clean Session.
 * @param out_len       Wyjście: długość zapisanej ramki w bajtach.
 * @return NULL w przypadku sukcesu, ERR_MQTT_BAD_ARG dla nieprawidłowych argumentów,
 *         ERR_MQTT_BUFFER_FULL gdy @p buf_sz jest niewystarczające.
 */
err_h sys_mqtt_codec_build_connect(uint8_t *buf, size_t buf_sz, const char *client_id, const char *username,
                                   const char *password, uint16_t keepalive_s, bool clean_session,
                                   size_t *out_len);

/**
 * @brief Buduje ramkę MQTT PUBLISH w buforze wyjściowym.
 * @param buf         Bufor wyjściowy na sformatowaną ramkę.
 * @param buf_sz      Rozmiar bufora @p buf w bajtach.
 * @param topic       Nazwa tematu (niepusta, zakończona NUL).
 * @param payload     Wskaźnik na ładunek (może być NULL tylko gdy @p payload_len == 0).
 * @param payload_len Długość ładunku w bajtach.
 * @param qos         Poziom QoS (0, 1 lub 2).
 * @param retain      Flaga RETAIN.
 * @param msg_id      Identyfikator pakietu (używany i wymagany niezerowy dla @p qos > 0).
 * @param out_len     Wyjście: długość zapisanej ramki w bajtach.
 * @return NULL w przypadku sukcesu, ERR_MQTT_BAD_ARG dla nieprawidłowych argumentów,
 *         ERR_MQTT_BUFFER_FULL gdy @p buf_sz jest niewystarczające.
 */
err_h sys_mqtt_codec_build_publish(uint8_t *buf, size_t buf_sz, const char *topic,
                                   const uint8_t *payload, size_t payload_len, sys_mqtt_qos_t qos,
                                   bool retain, uint16_t msg_id, size_t *out_len);

/**
 * @brief Buduje ramkę MQTT SUBSCRIBE w buforze wyjściowym.
 * @param buf     Bufor wyjściowy na sformatowaną ramkę.
 * @param buf_sz  Rozmiar bufora @p buf w bajtach.
 * @param topic   Filtr tematu (niepusty, zakończony NUL).
 * @param qos     Żądany poziom QoS (0, 1 lub 2).
 * @param msg_id  Niezerowy identyfikator pakietu.
 * @param out_len Wyjście: długość zapisanej ramki w bajtach.
 * @return NULL w przypadku sukcesu, ERR_MQTT_BAD_ARG dla nieprawidłowych argumentów,
 *         ERR_MQTT_BUFFER_FULL gdy @p buf_sz jest niewystarczające.
 */
err_h sys_mqtt_codec_build_subscribe(uint8_t *buf, size_t buf_sz, const char *topic,
                                     sys_mqtt_qos_t qos, uint16_t msg_id, size_t *out_len);

/**
 * @brief Buduje ramkę MQTT UNSUBSCRIBE w buforze wyjściowym.
 * @param buf     Bufor wyjściowy na sformatowaną ramkę.
 * @param buf_sz  Rozmiar bufora @p buf w bajtach.
 * @param topic   Filtr tematu (niepusty, zakończony NUL).
 * @param msg_id  Niezerowy identyfikator pakietu.
 * @param out_len Wyjście: długość zapisanej ramki w bajtach.
 * @return NULL w przypadku sukcesu, ERR_MQTT_BAD_ARG dla nieprawidłowych argumentów,
 *         ERR_MQTT_BUFFER_FULL gdy @p buf_sz jest niewystarczające.
 */
err_h sys_mqtt_codec_build_unsubscribe(uint8_t *buf, size_t buf_sz, const char *topic,
                                       uint16_t msg_id, size_t *out_len);

/**
 * @brief Buduje ramkę MQTT PINGREQ w buforze wyjściowym.
 * @param buf     Bufor wyjściowy na sformatowaną ramkę.
 * @param buf_sz  Rozmiar bufora @p buf w bajtach.
 * @param out_len Wyjście: długość zapisanej ramki w bajtach.
 * @return NULL w przypadku sukcesu, ERR_MQTT_BAD_ARG dla nieprawidłowych wskaźników,
 *         ERR_MQTT_BUFFER_FULL gdy @p buf_sz jest niewystarczające.
 */
err_h sys_mqtt_codec_build_pingreq(uint8_t *buf, size_t buf_sz, size_t *out_len);

/**
 * @brief Buduje ramkę MQTT DISCONNECT w buforze wyjściowym.
 * @param buf     Bufor wyjściowy na sformatowaną ramkę.
 * @param buf_sz  Rozmiar bufora @p buf w bajtach.
 * @param out_len Wyjście: długość zapisanej ramki w bajtach.
 * @return NULL w przypadku sukcesu, ERR_MQTT_BAD_ARG dla nieprawidłowych wskaźników,
 *         ERR_MQTT_BUFFER_FULL gdy @p buf_sz jest niewystarczające.
 */
err_h sys_mqtt_codec_build_disconnect(uint8_t *buf, size_t buf_sz, size_t *out_len);

/**
 * @brief Buduje ramkę MQTT PUBACK w buforze wyjściowym.
 * @param buf     Bufor wyjściowy na sformatowaną ramkę.
 * @param buf_sz  Rozmiar bufora @p buf w bajtach.
 * @param msg_id  Niezerowy identyfikator pakietu.
 * @param out_len Wyjście: długość zapisanej ramki w bajtach.
 * @return NULL w przypadku sukcesu, ERR_MQTT_BAD_ARG dla nieprawidłowych argumentów,
 *         ERR_MQTT_BUFFER_FULL gdy @p buf_sz jest niewystarczające.
 */
err_h sys_mqtt_codec_build_puback(uint8_t *buf, size_t buf_sz, uint16_t msg_id, size_t *out_len);

/**
 * @brief Rozpoznaje typ ramki sterującej MQTT na podstawie pierwszego bajtu nagłówka stałego.
 * @param buf      Bufor z danymi ramki.
 * @param len      Długość bufora @p buf w bajtach (musi być > 0).
 * @param out_type Wyjście: rozpoznany typ pakietu.
 * @return NULL w przypadku sukcesu, ERR_MQTT_BAD_ARG dla nieprawidłowych argumentów,
 *         ERR_MQTT_PROTOCOL dla zabronionego lub nieobsługiwanego typu pakietu.
 */
err_h sys_mqtt_codec_get_packet_type(const uint8_t *buf, size_t len,
                                     sys_mqtt_packet_type_t *out_type);

/**
 * @brief Dekoduje odebraną ramkę MQTT CONNACK.
 * @param buf                 Bufor z kompletną ramką CONNACK.
 * @param len                 Długość bufora @p buf w bajtach.
 * @param out_return_code     Wyjście: kod zwrotny CONNACK.
 * @param out_session_present Wyjście: flaga Session Present.
 * @return NULL w przypadku sukcesu, ERR_MQTT_BAD_ARG dla nieprawidłowych wskaźników,
 *         ERR_MQTT_PROTOCOL dla niezgodnej długości, typu lub struktury pakietu.
 */
err_h sys_mqtt_codec_parse_connack(const uint8_t *buf, size_t len, uint8_t *out_return_code,
                                   bool *out_session_present);

/**
 * @brief Dekoduje odebraną ramkę MQTT PUBLISH bez kopiowania danych.
 * @param buf             Bufor z kompletną ramką PUBLISH.
 * @param len             Długość bufora @p buf w bajtach.
 * @param out_topic       Wyjście: wskaźnik na początek tematu w @p buf.
 * @param out_topic_len   Wyjście: długość tematu w bajtach.
 * @param out_payload     Wyjście: wskaźnik na ładunek w @p buf (NULL gdy @p out_payload_len == 0).
 * @param out_payload_len Wyjście: długość ładunku w bajtach.
 * @param out_qos         Wyjście: poziom QoS pakietu.
 * @param out_msg_id      Wyjście: identyfikator pakietu (0 dla QoS 0).
 * @return NULL w przypadku sukcesu, ERR_MQTT_BAD_ARG dla nieprawidłowych wskaźników,
 *         ERR_MQTT_PROTOCOL dla niezgodnej długości, typu lub struktury pakietu.
 */
err_h sys_mqtt_codec_parse_publish(const uint8_t *buf, size_t len, const char **out_topic,
                                   size_t *out_topic_len, const uint8_t **out_payload,
                                   size_t *out_payload_len, sys_mqtt_qos_t *out_qos,
                                   uint16_t *out_msg_id);

/**
 * @brief Dekoduje odebraną ramkę MQTT SUBACK (pojedynczy kod zwrotny).
 * @param buf             Bufor z kompletną ramką SUBACK.
 * @param len             Długość bufora @p buf w bajtach.
 * @param out_msg_id      Wyjście: identyfikator pakietu.
 * @param out_return_code Wyjście: kod zwrotny SUBACK (0x00, 0x01, 0x02 lub 0x80).
 * @return NULL w przypadku sukcesu, ERR_MQTT_BAD_ARG dla nieprawidłowych wskaźników,
 *         ERR_MQTT_PROTOCOL dla niezgodnej długości, typu lub struktury pakietu.
 */
err_h sys_mqtt_codec_parse_suback(const uint8_t *buf, size_t len, uint16_t *out_msg_id,
                                  uint8_t *out_return_code);

/**
 * @brief Dekoduje odebraną ramkę MQTT PUBACK.
 * @param buf        Bufor z kompletną ramką PUBACK.
 * @param len        Długość bufora @p buf w bajtach.
 * @param out_msg_id Wyjście: identyfikator pakietu.
 * @return NULL w przypadku sukcesu, ERR_MQTT_BAD_ARG dla nieprawidłowych wskaźników,
 *         ERR_MQTT_PROTOCOL dla niezgodnej długości, typu lub struktury pakietu.
 */
err_h sys_mqtt_codec_parse_puback(const uint8_t *buf, size_t len, uint16_t *out_msg_id);

#endif /* SYS_MQTT_CODEC_H */
