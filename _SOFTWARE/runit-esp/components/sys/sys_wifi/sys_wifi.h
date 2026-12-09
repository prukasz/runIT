/**
 * @file sys_wifi.h
 * @brief Publiczny interfejs modułu adaptera Wi-Fi i gniazda TCP (Hardware Adapter / Proxy).
 *
 * Wzorce projektowe:
 *  - Hardware Adapter / Hardware Proxy: hermetyzuje sterownik sprzętowy ESP-IDF Wi-Fi
 *    oraz stos TCP/IP lwIP, udostępniając stabilny, obiektowy interfejs.
 *  - Object Pattern (styl obiektowy w C): wszystkie metody operują na wskaźniku `self`,
 *    brak ukrytego współdzielonego stanu w zmiennych globalnych lub statycznych.
 *  - State Pattern (maszyna stanów): śledzenie cyklu życia połączenia (RESET -> CONNECTED).
 *  - Accessors / Getters: dostęp do stanu wewnętrznego wyłącznie przez funkcje publiczne.
 *  - Natywny system błędów RunIT (`err_h` / `ERR_MOD_SYS_WIFI`): funkcje sterujące i
 *    kopiujące zwracają `err_h` (`NULL` oznacza sukces). Funkcje strumieniowe `send`/`receive`
 *    zachowują typ `int` (>= 0 liczba bajtów, < 0 błąd) dla zgodności z
 *    `sys_mqtt_transport_ops_t`.
 */
#ifndef SYS_WIFI_H
#define SYS_WIFI_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "freertos/FreeRTOS.h"
#include "freertos/event_groups.h"
#include "freertos/semphr.h"

#include "sys_wifi_errors.h"

#ifdef __cplusplus
extern "C" {
#endif

/** @brief Maksymalna długość nazwy sieci SSID (32 znaki wg IEEE 802.11 + bajt NUL). */
#define SYS_WIFI_SSID_MAX 33u

/** @brief Maksymalna długość hasła Wi-Fi (64 znaki WPA2 + bajt NUL). */
#define SYS_WIFI_PASSWORD_MAX 65u

/** @brief Maksymalna długość tekstowego adresu IPv4 ("255.255.255.255" + bajt NUL). */
#define SYS_WIFI_IP_MAX 16u

/** @brief Wartość oznaczająca brak otwartego gniazda TCP. */
#define SYS_WIFI_INVALID_SOCKET (-1)

/**
 * @brief Stany maszyny stanów połączenia Wi-Fi.
 */
//#ref-enum @alias Wi-Fi state
typedef enum sys_wifi_state {
    SYS_WIFI_STATE_RESET = 0,        //@alias Reset @description Uninitialized or deinitialized
    SYS_WIFI_STATE_INITIALIZED,      //@alias Initialized @description Resources created, not connected to AP
    SYS_WIFI_STATE_CONNECTING,       //@alias Connecting @description Associating with AP or waiting for DHCP IP
    SYS_WIFI_STATE_CONNECTED,        //@alias Connected @description Associated with AP and IP acquired
    SYS_WIFI_STATE_DISCONNECTED,     //@alias Disconnected @description Disconnected from AP
    SYS_WIFI_STATE_ERROR             //@alias Error @description Driver error or link failure
} sys_wifi_state_t;

/** @brief Zapowiedź typu instancji modułu sys_wifi. */
typedef struct sys_wifi sys_wifi_t;

/**
 * @brief Struktura kontekstu instancji adaptera Wi-Fi.
 */
struct sys_wifi {
    char ssid[SYS_WIFI_SSID_MAX];         /**< Nazwa sieci Wi-Fi (zakończona NUL). */
    char password[SYS_WIFI_PASSWORD_MAX]; /**< Hasło sieci Wi-Fi (zakończona NUL). */

    sys_wifi_state_t state;           /**< Aktualny stan maszyny stanów Wi-Fi. */
    int32_t last_error_code;          /**< Ostatni kod błędu sterownika lub gniazda. */
    bool is_ip_acquired;              /**< Czy uzyskano adres IPv4 (DHCP). */
    char ip_address[SYS_WIFI_IP_MAX]; /**< Przydzielony adres IPv4 jako tekst (zakończony NUL). */

    EventGroupHandle_t event_group; /**< Grupa zdarzeń FreeRTOS (połączenie, uzyskanie IP). */
    SemaphoreHandle_t mutex;        /**< Muteks FreeRTOS chroniący stan i operacje na łączu. */

    int tcp_socket_fd; /**< Deskryptor aktywnego gniazda TCP lub SYS_WIFI_INVALID_SOCKET. */
};

/* ----------------------------------------------------------------------------
 * Cykl życia obiektu (Konstruktor / Destruktor)
 * ------------------------------------------------------------------------- */

/**
 * @brief Inicjalizuje obiekt adaptera Wi-Fi, zeruje strukturę i tworzy prymitywy FreeRTOS.
 *
 * Ustawia `tcp_socket_fd = SYS_WIFI_INVALID_SOCKET` oraz przechodzi w stan
 * `SYS_WIFI_STATE_INITIALIZED`.
 *
 * @param self Wskaźnik na instancję obiektu sys_wifi.
 * @return NULL w przypadku sukcesu, ERR_WIFI_BAD_ARG gdy @p self == NULL,
 *         ERR_WIFI_NO_MEM przy błędzie tworzenia muteksu/event_group lub ERR_WIFI_HW.
 */
err_h sys_wifi_init(sys_wifi_t *self);

/**
 * @brief Zamyka aktywne gniazdo TCP, rozłącza Wi-Fi, zwalnia zasoby FreeRTOS i zeruje obiekt.
 *
 * Po wykonaniu przechodzi w stan `SYS_WIFI_STATE_RESET` (bezpieczne do ponownego wywołania).
 *
 * @param self Wskaźnik na instancję obiektu sys_wifi.
 * @return NULL w przypadku sukcesu lub ERR_WIFI_BAD_ARG gdy @p self == NULL.
 */
err_h sys_wifi_deinit(sys_wifi_t *self);

/* ----------------------------------------------------------------------------
 * Konfiguracja obiektu (Mutator / Setter)
 * ------------------------------------------------------------------------- */

/**
 * @brief Zapisuje dane uwierzytelniające sieci Wi-Fi (SSID i hasło) w kontekście obiektu.
 *
 * Hasło może być pustym napisem `""` (dla sieci otwartych), natomiast @p ssid musi być
 * niepuste i mieścić się w `SYS_WIFI_SSID_MAX` (maks. 32 znaki).
 *
 * @param self     Wskaźnik na instancję obiektu sys_wifi.
 * @param ssid     Nazwa sieci Wi-Fi (niepusta, zakończona NUL, długość < SYS_WIFI_SSID_MAX).
 * @param password Hasło sieci Wi-Fi (zakończone NUL, długość < SYS_WIFI_PASSWORD_MAX).
 * @return NULL w przypadku sukcesu, ERR_WIFI_BAD_ARG dla błędnych argumentów
 *         lub ERR_WIFI_BAD_STATE gdy obiekt nie został zainicjalizowany.
 */
err_h sys_wifi_configure(sys_wifi_t *self, const char *ssid, const char *password);

/* ----------------------------------------------------------------------------
 * Operacje sterowania łączem Wi-Fi
 * ------------------------------------------------------------------------- */

/**
 * @brief Inicjuje połączenie ze skonfigurowanym punktem dostępowym (AP) i oczekuje na adres IP.
 *
 * Wymaga wcześniejszego wywołania `sys_wifi_init()` oraz `sys_wifi_configure()`.
 *
 * @param self Wskaźnik na instancję obiektu sys_wifi.
 * @return NULL po nawiązaniu połączenia i uzyskaniu IP, ERR_WIFI_BAD_ARG gdy @p self == NULL,
 *         ERR_WIFI_BAD_STATE przy braku konfiguracji/inicjalizacji,
 *         ERR_WIFI_TIMEOUT lub ERR_WIFI_HW w razie błędu połączenia.
 */
err_h sys_wifi_connect(sys_wifi_t *self);

/**
 * @brief Rozłącza aktywne połączenie Wi-Fi, zamyka ewentualne gniazdo TCP i zeruje adres IP.
 *
 * @param self Wskaźnik na instancję obiektu sys_wifi.
 * @return NULL w przypadku sukcesu (w tym gdy łącze jest już rozłączone),
 *         ERR_WIFI_BAD_ARG gdy @p self == NULL lub ERR_WIFI_HW przy błędzie sterownika.
 */
err_h sys_wifi_disconnect(sys_wifi_t *self);

/* ----------------------------------------------------------------------------
 * Operacje na gnieździe sieciowym TCP (Transport strumienia danych)
 * ------------------------------------------------------------------------- */

/**
 * @brief Otwiera połączenie TCP ze wskazanym hostem i portem oraz zapisuje deskryptor w `self`.
 *
 * Wymaga aktywnego połączenia Wi-Fi z uzyskanym adresem IP (`is_ip_acquired == true`).
 *
 * @param self Wskaźnik na instancję obiektu sys_wifi.
 * @param host Adres IPv4 lub nazwa hosta serwera/brokera (niepusta, zakończona NUL).
 * @param port Numer portu TCP (niezerowy, np. 1883 dla MQTT).
 * @return NULL po otwarciu gniazda, ERR_WIFI_BAD_ARG dla nieprawidłowych argumentów,
 *         ERR_WIFI_BAD_STATE gdy brak połączenia Wi-Fi/IP lub gniazdo jest już otwarte,
 *         ERR_WIFI_SOCKET albo ERR_WIFI_TIMEOUT przy błędzie połączenia TCP.
 */
err_h sys_wifi_socket_open(sys_wifi_t *self, const char *host, uint16_t port);

/**
 * @brief Zamyka otwarte gniazdo TCP i ustawia `tcp_socket_fd = SYS_WIFI_INVALID_SOCKET`.
 *
 * Operacja jest idempotentna, gdy gniazdo jest już zamknięte.
 *
 * @param self Wskaźnik na instancję obiektu sys_wifi.
 * @return NULL w przypadku sukcesu lub ERR_WIFI_BAD_ARG gdy @p self == NULL.
 */
err_h sys_wifi_socket_close(sys_wifi_t *self);

/**
 * @brief Wysyła strumień bajtów przez otwarte gniazdo TCP.
 *
 * Zwraca `int` (zamiast `err_h`), aby przekazać liczbę faktycznie wysłanych bajtów (>= 0)
 * i zachować zgodność 1:1 z kontraktem `sys_mqtt_transport_ops_t::send`.
 *
 * @param self Wskaźnik na instancję obiektu sys_wifi.
 * @param data Wskaźnik na bufor danych do wysłania (może być NULL tylko gdy @p len == 0).
 * @param len  Liczba bajtów do wysłania.
 * @return Liczba wysłanych bajtów (>= 0) w przypadku sukcesu albo wartość < 0 przy błędzie
 *         (szczegóły zapisywane w `self->last_error_code`).
 */
int sys_wifi_send(sys_wifi_t *self, const uint8_t *data, size_t len);

/**
 * @brief Odbiera dostępne bajty z otwartego gniazda TCP
 *        (tryb nieblokujący lub z krótkim timeoutem).
 *
 * Zwraca `int` (zamiast `err_h`), aby rozróżnić liczbę odebranych bajtów (> 0),
 * brak danych (0) i błąd gniazda (< 0), zgodnie z `sys_mqtt_transport_ops_t::receive`.
 *
 * @param self    Wskaźnik na instancję obiektu sys_wifi.
 * @param buf     Bufor docelowy na odebrane bajty.
 * @param max_len Maksymalna liczba bajtów do odebrania.
 * @return Liczba odebranych bajtów (> 0), 0 gdy brak nowych danych
 *         (EAGAIN / EWOULDBLOCK / timeout), albo wartość < 0 przy błędzie gniazda
 *         (szczegóły w `self->last_error_code`).
 */
int sys_wifi_receive(sys_wifi_t *self, uint8_t *buf, size_t max_len);

/* ----------------------------------------------------------------------------
 * Funkcje dostępu do danych (Gettery / Accessors)
 * ------------------------------------------------------------------------- */

/**
 * @brief Zwraca bieżący stan maszyny stanów adaptera Wi-Fi.
 * @param self Wskaźnik na instancję obiektu sys_wifi (może być NULL).
 * @return Aktualny stan połączenia albo `SYS_WIFI_STATE_RESET` gdy @p self == NULL.
 */
sys_wifi_state_t sys_wifi_get_state(const sys_wifi_t *self);

/**
 * @brief Sprawdza, czy moduł znajduje się w stanie `SYS_WIFI_STATE_CONNECTED`.
 * @param self Wskaźnik na instancję obiektu sys_wifi (może być NULL).
 * @return `true` gdy @p self != NULL i stan to `SYS_WIFI_STATE_CONNECTED`, inaczej `false`.
 */
bool sys_wifi_is_connected(const sys_wifi_t *self);

/**
 * @brief Sprawdza, czy interfejs Wi-Fi posiada przydzielony adres IPv4.
 * @param self Wskaźnik na instancję obiektu sys_wifi (może być NULL).
 * @return `true` gdy @p self != NULL i uzyskano adres IP, w przeciwnym razie `false`.
 */
bool sys_wifi_is_ip_acquired(const sys_wifi_t *self);

/**
 * @brief Zwraca ostatni zarejestrowany kod błędu sterownika lub warstwy gniazd.
 * @param self Wskaźnik na instancję obiektu sys_wifi (może być NULL).
 * @return Ostatni kod błędu albo 0 gdy @p self == NULL lub nie wystąpił błąd.
 */
int32_t sys_wifi_get_last_error(const sys_wifi_t *self);

/**
 * @brief Zwraca deskryptor aktywnego gniazda TCP.
 * @param self Wskaźnik na instancję obiektu sys_wifi (może być NULL).
 * @return Deskryptor gniazda (>= 0) albo `SYS_WIFI_INVALID_SOCKET` (-1)
 *         gdy brak gniazda lub @p self == NULL.
 */
int sys_wifi_get_socket_fd(const sys_wifi_t *self);

/**
 * @brief Kopiuje aktualny adres IPv4 (zakończony NUL) do bufora wyjściowego.
 *
 * @param self    Wskaźnik na instancję obiektu sys_wifi.
 * @param buf     Bufor docelowy na napis z adresem IP.
 * @param max_len Pojemność bufora @p buf w bajtach (łącznie z bajtem NUL).
 * @return NULL w przypadku sukcesu, ERR_WIFI_BAD_ARG dla NULL/@p max_len == 0,
 *         ERR_WIFI_BAD_STATE gdy brak adresu IP lub ERR_WIFI_BUF_TOO_SMALL gdy bufor jest za mały.
 */
err_h sys_wifi_get_ip(const sys_wifi_t *self, char *buf, size_t max_len);

/**
 * @brief Kopiuje skonfigurowaną nazwę sieci SSID (zakończoną NUL) do bufora wyjściowego.
 *
 * @param self    Wskaźnik na instancję obiektu sys_wifi.
 * @param buf     Bufor docelowy na napis z nazwą SSID.
 * @param max_len Pojemność bufora @p buf w bajtach (łącznie z bajtem NUL).
 * @return NULL w przypadku sukcesu, ERR_WIFI_BAD_ARG dla NULL/@p max_len == 0,
 *         ERR_WIFI_BAD_STATE gdy SSID nie zostało skonfigurowane lub ERR_WIFI_BUF_TOO_SMALL.
 */
err_h sys_wifi_get_ssid(const sys_wifi_t *self, char *buf, size_t max_len);

/* ----------------------------------------------------------------------------
 * Domyślna instancja płyty (używana przez router MODULE_ID_WIFI)
 * ------------------------------------------------------------------------- */

/**
 * @brief Rejestruje domyślną instancję `sys_wifi_t` płyty dla routera `MODULE_ID_WIFI`.
 * @param self Wskaźnik na zainicjalizowaną instancję (lub NULL, aby wyrejestrować).
 */
void sys_wifi_set_default(sys_wifi_t *self);

/**
 * @brief Zwraca zarejestrowaną domyślną instancję `sys_wifi_t` płyty (lub NULL).
 */
sys_wifi_t *sys_wifi_get_default(void);

#ifdef __cplusplus
}
#endif

#endif /* SYS_WIFI_H */
