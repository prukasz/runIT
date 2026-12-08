/**
 * @file sys_wifi.c
 * @brief Implementacja modułu adaptera Wi-Fi i gniazda TCP (Hardware Adapter / Proxy).
 *
 * Hermetyzuje sterownik ESP-IDF Wi-Fi (`esp_wifi`, `esp_netif`, `esp_event`) oraz
 * warstwę gniazd TCP lwIP (`lwip/sockets.h`, `lwip/netdb.h`), udostępniając interfejs
 * zdefiniowany w `sys_wifi.h` i zachowując pełną zgodność z `sys_mqtt_provider` oraz
 * `sys_mqtt_client` (`sys_mqtt_transport_ops_t`).
 */
#include "sys_wifi.h"

#include <errno.h>
#include <fcntl.h>
#include <limits.h>
#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>
#include <stdio.h>
#include <string.h>
#include <sys/time.h>

#include "esp_err.h"
#include "esp_event.h"
#include "esp_log.h"
#include "esp_netif.h"
#include "esp_wifi.h"
#include "kconfig/sys_wifi.h"
#include "lwip/netdb.h"
#include "lwip/sockets.h"

#define TAG "sys_wifi"

/** @brief Domyślny timeout oczekiwania na muteks instancji [ms]. */
#define SYS_WIFI_MUTEX_TIMEOUT_MS 1000u

/** @brief Timeout nawiązania połączenia Wi-Fi i uzyskania adresu IP [ms]. */
#define SYS_WIFI_CONNECT_TIMEOUT_MS ((uint32_t)CONFIG_SYS_WIFI_CONNECT_TIMEOUT_MS)

/** @brief Maksymalna liczba automatycznych ponowień próby połączenia STA podczas connect(). */
#define SYS_WIFI_MAX_CONNECT_RETRIES 3u

/** @brief Timeout nawiązania połączenia TCP w sys_wifi_socket_open() [ms]. */
#define SYS_WIFI_SOCKET_CONNECT_TIMEOUT_MS ((uint32_t)CONFIG_SYS_WIFI_SOCKET_CONNECT_TIMEOUT_MS)

/** @brief Timeout operacji send() na gnieździe TCP [ms]. */
#define SYS_WIFI_SOCKET_SEND_TIMEOUT_MS 5000u

/** @brief Zapasowy timeout operacji recv() na gnieździe TCP [ms]. */
#define SYS_WIFI_SOCKET_RECV_TIMEOUT_MS 50u

/** @brief Bity zdarzeń w `self->event_group`. */
#define SYS_WIFI_EVT_CONNECTED_BIT ((EventBits_t)(1u << 0u))
#define SYS_WIFI_EVT_GOT_IP_BIT    ((EventBits_t)(1u << 1u))
#define SYS_WIFI_EVT_FAIL_BIT      ((EventBits_t)(1u << 2u))
#define SYS_WIFI_EVT_ALL_BITS      (SYS_WIFI_EVT_CONNECTED_BIT | SYS_WIFI_EVT_GOT_IP_BIT | SYS_WIFI_EVT_FAIL_BIT)

ERR_MODULE_DEFINE(MODULE_ID_WIFI, ERR_SYS_WIFI_MAP)

/**
 * @brief Prywatny stan zasobów warstwy sprzętowej ESP-IDF (jeden fizyczny interfejs STA).
 *
 * Przechowywany wyłącznie wewnątrz adaptera, aby publiczna struktura `sys_wifi_t` w `sys_wifi.h`
 * pozostała całkowicie niezależna od typów ESP-IDF.
 */
static struct {
    sys_wifi_t *owner;
    sys_wifi_t *default_inst;
    esp_netif_t *sta_netif;
    esp_event_handler_instance_t wifi_evt_inst;
    esp_event_handler_instance_t ip_evt_inst;
    uint8_t retry_count;
    bool driver_initialized;
    bool wifi_started;
    bool disconnect_requested;
} s_hw;

/* ----------------------------------------------------------------------------
 * Pomocniki synchronizacji i walidacji
 * ------------------------------------------------------------------------- */

static err_h lock_self(const sys_wifi_t *self)
{
    if (self->mutex == NULL) {
        return ERR_NEW(ERR_WIFI_BAD_STATE, .state = (uint8_t)self->state);
    }
    if (xSemaphoreTake(self->mutex, pdMS_TO_TICKS(SYS_WIFI_MUTEX_TIMEOUT_MS)) != pdTRUE) {
        return ERR_NEW(ERR_WIFI_TIMEOUT, .timeout_ms = SYS_WIFI_MUTEX_TIMEOUT_MS);
    }
    return NULL;
}

static void unlock_self(const sys_wifi_t *self)
{
    if (self->mutex != NULL) {
        (void)xSemaphoreGive(self->mutex);
    }
}

/* ----------------------------------------------------------------------------
 * Warstwa adaptera gniazd TCP (lwIP / BSD Sockets)
 * ------------------------------------------------------------------------- */

static void hw_socket_close_fd(int *fd)
{
    if (fd == NULL || *fd == SYS_WIFI_INVALID_SOCKET) {
        return;
    }

    int s = *fd;
    *fd = SYS_WIFI_INVALID_SOCKET;
    (void)shutdown(s, SHUT_RDWR);
    (void)close(s);
}

static void hw_socket_configure_options(int fd)
{
    int flag = 1;
    (void)setsockopt(fd, IPPROTO_TCP, TCP_NODELAY, &flag, sizeof(flag));
    (void)setsockopt(fd, SOL_SOCKET, SO_KEEPALIVE, &flag, sizeof(flag));

    struct timeval snd_tv = {
        .tv_sec = (long)(SYS_WIFI_SOCKET_SEND_TIMEOUT_MS / 1000u),
        .tv_usec = (long)((SYS_WIFI_SOCKET_SEND_TIMEOUT_MS % 1000u) * 1000u),
    };
    (void)setsockopt(fd, SOL_SOCKET, SO_SNDTIMEO, &snd_tv, sizeof(snd_tv));

    struct timeval rcv_tv = {
        .tv_sec = (long)(SYS_WIFI_SOCKET_RECV_TIMEOUT_MS / 1000u),
        .tv_usec = (long)((SYS_WIFI_SOCKET_RECV_TIMEOUT_MS % 1000u) * 1000u),
    };
    (void)setsockopt(fd, SOL_SOCKET, SO_RCVTIMEO, &rcv_tv, sizeof(rcv_tv));
}

static bool hw_socket_wait_connect(int fd, uint32_t timeout_ms, int32_t *out_errno, bool *out_timed_out)
{
    fd_set wfds;
    fd_set efds;
    FD_ZERO(&wfds);
    FD_ZERO(&efds);
    FD_SET(fd, &wfds);
    FD_SET(fd, &efds);

    struct timeval tv = {
        .tv_sec = (long)(timeout_ms / 1000u),
        .tv_usec = (long)((timeout_ms % 1000u) * 1000u),
    };

    int sel = select(fd + 1, NULL, &wfds, &efds, &tv);
    if (sel == 0) {
        *out_errno = ETIMEDOUT;
        *out_timed_out = true;
        return false;
    }
    if (sel < 0) {
        *out_errno = (int32_t)errno;
        *out_timed_out = false;
        return false;
    }

    int so_err = 0;
    socklen_t so_len = sizeof(so_err);
    if (getsockopt(fd, SOL_SOCKET, SO_ERROR, &so_err, &so_len) < 0) {
        *out_errno = (int32_t)errno;
        *out_timed_out = false;
        return false;
    }
    if (so_err != 0) {
        *out_errno = (int32_t)so_err;
        *out_timed_out = (so_err == ETIMEDOUT);
        return false;
    }

    return true;
}

static bool hw_socket_try_addr(const struct addrinfo *addr, uint32_t timeout_ms, int *out_fd,
                               int32_t *out_errno, bool *out_timed_out)
{
    int fd = socket(addr->ai_family, addr->ai_socktype, addr->ai_protocol);
    if (fd < 0) {
        *out_errno = (int32_t)errno;
        *out_timed_out = false;
        return false;
    }

    int orig_flags = fcntl(fd, F_GETFL, 0);
    if (orig_flags < 0 || fcntl(fd, F_SETFL, orig_flags | O_NONBLOCK) < 0) {
        *out_errno = (int32_t)errno;
        *out_timed_out = false;
        (void)close(fd);
        return false;
    }

    int rc = connect(fd, addr->ai_addr, addr->ai_addrlen);
    if (rc < 0) {
        if (errno != EINPROGRESS) {
            *out_errno = (int32_t)errno;
            *out_timed_out = false;
            (void)close(fd);
            return false;
        }
        if (!hw_socket_wait_connect(fd, timeout_ms, out_errno, out_timed_out)) {
            (void)close(fd);
            return false;
        }
    }

    if (fcntl(fd, F_SETFL, orig_flags & ~O_NONBLOCK) < 0) {
        *out_errno = (int32_t)errno;
        *out_timed_out = false;
        (void)close(fd);
        return false;
    }

    hw_socket_configure_options(fd);
    *out_fd = fd;
    return true;
}

static bool hw_socket_connect(const char *host, uint16_t port, uint32_t timeout_ms, int *out_fd,
                              int32_t *out_errno, bool *out_timed_out)
{
    char port_str[6];
    (void)snprintf(port_str, sizeof(port_str), "%u", (unsigned int)port);

    struct addrinfo hints;
    memset(&hints, 0, sizeof(hints));
    hints.ai_family = AF_INET;
    hints.ai_socktype = SOCK_STREAM;
    hints.ai_protocol = IPPROTO_TCP;

    struct addrinfo *res = NULL;
    int gai_rc = getaddrinfo(host, port_str, &hints, &res);
    if (gai_rc != 0 || res == NULL) {
        *out_errno = (gai_rc != 0) ? (int32_t)gai_rc : (int32_t)EHOSTUNREACH;
        *out_timed_out = false;
        return false;
    }

    bool connected = false;
    *out_errno = EHOSTUNREACH;
    *out_timed_out = false;

    for (const struct addrinfo *it = res; it != NULL; it = it->ai_next) {
        if (hw_socket_try_addr(it, timeout_ms, out_fd, out_errno, out_timed_out)) {
            connected = true;
            break;
        }
    }

    freeaddrinfo(res);
    return connected;
}

/* ----------------------------------------------------------------------------
 * Warstwa adaptera sterownika ESP-IDF Wi-Fi (`esp_wifi` / `esp_event`)
 * ------------------------------------------------------------------------- */

static void handle_wifi_event(sys_wifi_t *self, int32_t event_id, void *event_data)
{
    switch (event_id) {
    case WIFI_EVENT_STA_START: {
        ESP_LOGD(TAG, "STA started, initiating connection");
        esp_err_t rc = esp_wifi_connect();
        if (rc != ESP_OK) {
            if (xSemaphoreTake(self->mutex, pdMS_TO_TICKS(SYS_WIFI_MUTEX_TIMEOUT_MS)) == pdTRUE) {
                self->last_error_code = (int32_t)rc;
                self->state = SYS_WIFI_STATE_ERROR;
                (void)xSemaphoreGive(self->mutex);
            }
            (void)xEventGroupSetBits(self->event_group, SYS_WIFI_EVT_FAIL_BIT);
        }
        break;
    }

    case WIFI_EVENT_STA_STOP:
        if (xSemaphoreTake(self->mutex, pdMS_TO_TICKS(SYS_WIFI_MUTEX_TIMEOUT_MS)) == pdTRUE) {
            s_hw.wifi_started = false;
            self->is_ip_acquired = false;
            memset(self->ip_address, 0, sizeof(self->ip_address));
            (void)xSemaphoreGive(self->mutex);
        }
        (void)xEventGroupClearBits(self->event_group, SYS_WIFI_EVT_CONNECTED_BIT | SYS_WIFI_EVT_GOT_IP_BIT);
        break;

    case WIFI_EVENT_STA_CONNECTED:
        ESP_LOGD(TAG, "STA associated with AP");
        (void)xEventGroupSetBits(self->event_group, SYS_WIFI_EVT_CONNECTED_BIT);
        break;

    case WIFI_EVENT_STA_DISCONNECTED: {
        const wifi_event_sta_disconnected_t *disc = (const wifi_event_sta_disconnected_t *)event_data;
        int32_t reason = (disc != NULL) ? (int32_t)disc->reason : (int32_t)ESP_FAIL;
        bool should_retry = false;

        if (xSemaphoreTake(self->mutex, pdMS_TO_TICKS(SYS_WIFI_MUTEX_TIMEOUT_MS)) == pdTRUE) {
            bool was_connecting = (self->state == SYS_WIFI_STATE_CONNECTING);
            bool intentional = s_hw.disconnect_requested;

            self->is_ip_acquired = false;
            memset(self->ip_address, 0, sizeof(self->ip_address));

            if (intentional) {
                self->state = SYS_WIFI_STATE_DISCONNECTED;
                s_hw.retry_count = 0u;
            } else if (was_connecting && s_hw.retry_count < SYS_WIFI_MAX_CONNECT_RETRIES) {
                s_hw.retry_count++;
                self->last_error_code = reason;
                should_retry = true;
            } else {
                self->last_error_code = reason;
                self->state = was_connecting ? SYS_WIFI_STATE_ERROR : SYS_WIFI_STATE_DISCONNECTED;
            }

            (void)xSemaphoreGive(self->mutex);
        }

        (void)xEventGroupClearBits(self->event_group, SYS_WIFI_EVT_CONNECTED_BIT | SYS_WIFI_EVT_GOT_IP_BIT);

        if (should_retry) {
            ESP_LOGD(TAG, "STA disconnected (reason=%ld), retrying (%u/%u)", (long)reason,
                     (unsigned int)s_hw.retry_count, (unsigned int)SYS_WIFI_MAX_CONNECT_RETRIES);
            esp_err_t rc = esp_wifi_connect();
            if (rc != ESP_OK) {
                if (xSemaphoreTake(self->mutex, pdMS_TO_TICKS(SYS_WIFI_MUTEX_TIMEOUT_MS)) == pdTRUE) {
                    self->last_error_code = (int32_t)rc;
                    self->state = SYS_WIFI_STATE_ERROR;
                    (void)xSemaphoreGive(self->mutex);
                }
                (void)xEventGroupSetBits(self->event_group, SYS_WIFI_EVT_FAIL_BIT);
            }
        } else {
            ESP_LOGD(TAG, "STA disconnected (reason=%ld)", (long)reason);
            (void)xEventGroupSetBits(self->event_group, SYS_WIFI_EVT_FAIL_BIT);
        }
        break;
    }

    default:
        break;
    }
}

static void handle_ip_event(sys_wifi_t *self, int32_t event_id, void *event_data)
{
    if (event_id == IP_EVENT_STA_GOT_IP) {
        const ip_event_got_ip_t *evt = (const ip_event_got_ip_t *)event_data;
        if (evt == NULL) {
            return;
        }

        char ip_buf[SYS_WIFI_IP_MAX];
        (void)snprintf(ip_buf, sizeof(ip_buf), IPSTR, IP2STR(&evt->ip_info.ip));

        if (xSemaphoreTake(self->mutex, pdMS_TO_TICKS(SYS_WIFI_MUTEX_TIMEOUT_MS)) == pdTRUE) {
            memcpy(self->ip_address, ip_buf, sizeof(self->ip_address));
            self->is_ip_acquired = true;
            self->state = SYS_WIFI_STATE_CONNECTED;
            self->last_error_code = 0;
            s_hw.retry_count = 0u;
            (void)xSemaphoreGive(self->mutex);
        }

        ESP_LOGD(TAG, "STA acquired IP: %s", ip_buf);
        (void)xEventGroupSetBits(self->event_group, SYS_WIFI_EVT_CONNECTED_BIT | SYS_WIFI_EVT_GOT_IP_BIT);
    } else if (event_id == IP_EVENT_STA_LOST_IP) {
        if (xSemaphoreTake(self->mutex, pdMS_TO_TICKS(SYS_WIFI_MUTEX_TIMEOUT_MS)) == pdTRUE) {
            self->is_ip_acquired = false;
            memset(self->ip_address, 0, sizeof(self->ip_address));
            if (self->state == SYS_WIFI_STATE_CONNECTED) {
                self->state = SYS_WIFI_STATE_CONNECTING;
            }
            (void)xSemaphoreGive(self->mutex);
        }

        ESP_LOGD(TAG, "STA lost IP address");
        (void)xEventGroupClearBits(self->event_group, SYS_WIFI_EVT_GOT_IP_BIT);
    }
}

static void hw_wifi_event_handler(void *arg, esp_event_base_t event_base, int32_t event_id,
                                  void *event_data)
{
    sys_wifi_t *self = (sys_wifi_t *)arg;
    if (self == NULL || self != s_hw.owner || self->mutex == NULL || self->event_group == NULL) {
        return;
    }

    if (event_base == WIFI_EVENT) {
        handle_wifi_event(self, event_id, event_data);
    } else if (event_base == IP_EVENT) {
        handle_ip_event(self, event_id, event_data);
    }
}

static void hw_wifi_release_resources(void)
{
    if (s_hw.ip_evt_inst != NULL) {
        (void)esp_event_handler_instance_unregister(IP_EVENT, ESP_EVENT_ANY_ID, s_hw.ip_evt_inst);
        s_hw.ip_evt_inst = NULL;
    }
    if (s_hw.wifi_evt_inst != NULL) {
        (void)esp_event_handler_instance_unregister(WIFI_EVENT, ESP_EVENT_ANY_ID, s_hw.wifi_evt_inst);
        s_hw.wifi_evt_inst = NULL;
    }
    if (s_hw.wifi_started) {
        s_hw.disconnect_requested = true;
        (void)esp_wifi_disconnect();
        (void)esp_wifi_stop();
        s_hw.wifi_started = false;
    }
    if (s_hw.driver_initialized) {
        (void)esp_wifi_deinit();
        s_hw.driver_initialized = false;
    }
    if (s_hw.sta_netif != NULL) {
        esp_netif_destroy_default_wifi(s_hw.sta_netif);
        s_hw.sta_netif = NULL;
    }

    s_hw.owner = NULL;
    s_hw.retry_count = 0u;
    s_hw.disconnect_requested = false;
}

static err_h hw_wifi_init_driver(sys_wifi_t *self)
{
    esp_err_t rc = esp_netif_init();
    if (rc != ESP_OK && rc != ESP_ERR_INVALID_STATE) {
        self->last_error_code = (int32_t)rc;
        return ERR_NEW(ERR_WIFI_HW, .esp_err = (int32_t)rc);
    }

    rc = esp_event_loop_create_default();
    if (rc != ESP_OK && rc != ESP_ERR_INVALID_STATE) {
        self->last_error_code = (int32_t)rc;
        return ERR_NEW(ERR_WIFI_HW, .esp_err = (int32_t)rc);
    }

    s_hw.sta_netif = esp_netif_create_default_wifi_sta();
    if (s_hw.sta_netif == NULL) {
        self->last_error_code = (int32_t)ESP_ERR_NO_MEM;
        return ERR_NEW(ERR_WIFI_NO_MEM);
    }

    wifi_init_config_t cfg = WIFI_INIT_CONFIG_DEFAULT();
    rc = esp_wifi_init(&cfg);
    if (rc != ESP_OK) {
        self->last_error_code = (int32_t)rc;
        hw_wifi_release_resources();
        return ERR_NEW(ERR_WIFI_HW, .esp_err = (int32_t)rc);
    }
    s_hw.driver_initialized = true;

    rc = esp_wifi_set_storage(WIFI_STORAGE_RAM);
    if (rc != ESP_OK) {
        self->last_error_code = (int32_t)rc;
        hw_wifi_release_resources();
        return ERR_NEW(ERR_WIFI_HW, .esp_err = (int32_t)rc);
    }

    s_hw.owner = self;

    rc = esp_event_handler_instance_register(WIFI_EVENT, ESP_EVENT_ANY_ID, hw_wifi_event_handler,
                                             self, &s_hw.wifi_evt_inst);
    if (rc != ESP_OK) {
        self->last_error_code = (int32_t)rc;
        hw_wifi_release_resources();
        return ERR_NEW(ERR_WIFI_HW, .esp_err = (int32_t)rc);
    }

    rc = esp_event_handler_instance_register(IP_EVENT, ESP_EVENT_ANY_ID, hw_wifi_event_handler,
                                             self, &s_hw.ip_evt_inst);
    if (rc != ESP_OK) {
        self->last_error_code = (int32_t)rc;
        hw_wifi_release_resources();
        return ERR_NEW(ERR_WIFI_HW, .esp_err = (int32_t)rc);
    }

    rc = esp_wifi_set_mode(WIFI_MODE_STA);
    if (rc != ESP_OK) {
        self->last_error_code = (int32_t)rc;
        hw_wifi_release_resources();
        return ERR_NEW(ERR_WIFI_HW, .esp_err = (int32_t)rc);
    }

    return NULL;
}

static esp_err_t hw_wifi_apply_config_and_start(const sys_wifi_t *self)
{
    wifi_config_t wifi_cfg;
    memset(&wifi_cfg, 0, sizeof(wifi_cfg));

    size_t ssid_len = strlen(self->ssid);
    size_t pass_len = strlen(self->password);
    memcpy(wifi_cfg.sta.ssid, self->ssid, ssid_len);
    if (pass_len > 0u) {
        memcpy(wifi_cfg.sta.password, self->password, pass_len);
        wifi_cfg.sta.threshold.authmode = WIFI_AUTH_WPA_PSK;
    } else {
        wifi_cfg.sta.threshold.authmode = WIFI_AUTH_OPEN;
    }

    esp_err_t rc = esp_wifi_set_mode(WIFI_MODE_STA);
    if (rc != ESP_OK) {
        return rc;
    }

    rc = esp_wifi_set_config(WIFI_IF_STA, &wifi_cfg);
    if (rc != ESP_OK) {
        return rc;
    }

    if (!s_hw.wifi_started) {
        rc = esp_wifi_start();
        if (rc != ESP_OK) {
            return rc;
        }
        s_hw.wifi_started = true;
        return ESP_OK;
    }

    return esp_wifi_connect();
}

/* ----------------------------------------------------------------------------
 * Cykl życia obiektu (Konstruktor / Destruktor)
 * ------------------------------------------------------------------------- */

err_h sys_wifi_init(sys_wifi_t *self)
{
    if (self == NULL) {
        return ERR_NEW(ERR_WIFI_BAD_ARG);
    }
    if (s_hw.owner != NULL) {
        return ERR_NEW(ERR_WIFI_BAD_STATE, .state = (uint8_t)self->state);
    }

    memset(self, 0, sizeof(*self));
    self->tcp_socket_fd = SYS_WIFI_INVALID_SOCKET;
    self->state = SYS_WIFI_STATE_RESET;

    self->mutex = xSemaphoreCreateMutex();
    if (self->mutex == NULL) {
        return ERR_NEW(ERR_WIFI_NO_MEM);
    }

    self->event_group = xEventGroupCreate();
    if (self->event_group == NULL) {
        vSemaphoreDelete(self->mutex);
        self->mutex = NULL;
        return ERR_NEW(ERR_WIFI_NO_MEM);
    }

    err_h err = hw_wifi_init_driver(self);
    if (err != NULL) {
        int32_t saved_err = self->last_error_code;
        vEventGroupDelete(self->event_group);
        vSemaphoreDelete(self->mutex);
        memset(self, 0, sizeof(*self));
        self->tcp_socket_fd = SYS_WIFI_INVALID_SOCKET;
        self->state = SYS_WIFI_STATE_RESET;
        self->last_error_code = saved_err;
        return err;
    }

    self->state = SYS_WIFI_STATE_INITIALIZED;
    return NULL;
}

err_h sys_wifi_deinit(sys_wifi_t *self)
{
    if (self == NULL) {
        return ERR_NEW(ERR_WIFI_BAD_ARG);
    }

    if (self->state == SYS_WIFI_STATE_RESET && self->mutex == NULL && self->event_group == NULL) {
        self->tcp_socket_fd = SYS_WIFI_INVALID_SOCKET;
        return NULL;
    }

    hw_socket_close_fd(&self->tcp_socket_fd);

    if (s_hw.default_inst == self) {
        s_hw.default_inst = NULL;
    }
    if (s_hw.owner == self) {
        hw_wifi_release_resources();
    }

    if (self->event_group != NULL) {
        vEventGroupDelete(self->event_group);
    }
    if (self->mutex != NULL) {
        vSemaphoreDelete(self->mutex);
    }

    memset(self, 0, sizeof(*self));
    self->tcp_socket_fd = SYS_WIFI_INVALID_SOCKET;
    self->state = SYS_WIFI_STATE_RESET;
    return NULL;
}

/* ----------------------------------------------------------------------------
 * Konfiguracja obiektu (Mutator / Setter)
 * ------------------------------------------------------------------------- */

err_h sys_wifi_configure(sys_wifi_t *self, const char *ssid, const char *password)
{
    if (self == NULL || ssid == NULL || password == NULL) {
        return ERR_NEW(ERR_WIFI_BAD_ARG);
    }

    size_t ssid_len = strlen(ssid);
    size_t pass_len = strlen(password);
    if (ssid_len == 0u || ssid_len >= SYS_WIFI_SSID_MAX || pass_len >= SYS_WIFI_PASSWORD_MAX) {
        return ERR_NEW(ERR_WIFI_BAD_ARG);
    }

    if (self->state == SYS_WIFI_STATE_RESET || self->mutex == NULL) {
        return ERR_NEW(ERR_WIFI_BAD_STATE, .state = (uint8_t)self->state);
    }

    ERR_TRY(lock_self(self));

    if (self->state == SYS_WIFI_STATE_RESET) {
        unlock_self(self);
        return ERR_NEW(ERR_WIFI_BAD_STATE, .state = (uint8_t)SYS_WIFI_STATE_RESET);
    }

    memset(self->ssid, 0, sizeof(self->ssid));
    memset(self->password, 0, sizeof(self->password));
    memcpy(self->ssid, ssid, ssid_len + 1u);
    memcpy(self->password, password, pass_len + 1u);

    unlock_self(self);
    return NULL;
}

/* ----------------------------------------------------------------------------
 * Operacje sterowania łączem Wi-Fi
 * ------------------------------------------------------------------------- */

err_h sys_wifi_connect(sys_wifi_t *self)
{
    if (self == NULL) {
        return ERR_NEW(ERR_WIFI_BAD_ARG);
    }
    if (self->state == SYS_WIFI_STATE_RESET || self->mutex == NULL || self->event_group == NULL) {
        return ERR_NEW(ERR_WIFI_BAD_STATE, .state = (uint8_t)self->state);
    }

    ERR_TRY(lock_self(self));

    if (self->state == SYS_WIFI_STATE_RESET || self->ssid[0] == '\0' || s_hw.owner != self) {
        uint8_t st = (uint8_t)self->state;
        unlock_self(self);
        return ERR_NEW(ERR_WIFI_BAD_STATE, .state = st);
    }

    if (self->state == SYS_WIFI_STATE_CONNECTED && self->is_ip_acquired) {
        unlock_self(self);
        return NULL;
    }

    if (self->state == SYS_WIFI_STATE_CONNECTING) {
        unlock_self(self);
        return ERR_NEW(ERR_WIFI_BAD_STATE, .state = (uint8_t)SYS_WIFI_STATE_CONNECTING);
    }

    self->is_ip_acquired = false;
    memset(self->ip_address, 0, sizeof(self->ip_address));
    self->last_error_code = 0;
    self->state = SYS_WIFI_STATE_CONNECTING;
    s_hw.disconnect_requested = false;
    s_hw.retry_count = 0u;
    (void)xEventGroupClearBits(self->event_group, SYS_WIFI_EVT_ALL_BITS);

    esp_err_t rc = hw_wifi_apply_config_and_start(self);
    if (rc != ESP_OK) {
        self->last_error_code = (int32_t)rc;
        self->state = SYS_WIFI_STATE_ERROR;
        unlock_self(self);
        return ERR_NEW(ERR_WIFI_HW, .esp_err = (int32_t)rc);
    }

    EventGroupHandle_t evt_group = self->event_group;
    unlock_self(self);

    EventBits_t bits = xEventGroupWaitBits(evt_group, SYS_WIFI_EVT_GOT_IP_BIT | SYS_WIFI_EVT_FAIL_BIT,
                                           pdFALSE, pdFALSE,
                                           pdMS_TO_TICKS(SYS_WIFI_CONNECT_TIMEOUT_MS));

    ERR_TRY(lock_self(self));

    if ((bits & SYS_WIFI_EVT_GOT_IP_BIT) != 0u && self->is_ip_acquired) {
        self->state = SYS_WIFI_STATE_CONNECTED;
        unlock_self(self);
        return NULL;
    }

    if ((bits & SYS_WIFI_EVT_FAIL_BIT) != 0u) {
        int32_t err_code = (self->last_error_code != 0) ? self->last_error_code : (int32_t)ESP_FAIL;
        if (self->state != SYS_WIFI_STATE_DISCONNECTED) {
            self->state = SYS_WIFI_STATE_ERROR;
        }
        unlock_self(self);
        return ERR_NEW(ERR_WIFI_HW, .esp_err = err_code);
    }

    s_hw.disconnect_requested = true;
    (void)esp_wifi_disconnect();
    self->is_ip_acquired = false;
    memset(self->ip_address, 0, sizeof(self->ip_address));
    self->last_error_code = (int32_t)ESP_ERR_TIMEOUT;
    self->state = SYS_WIFI_STATE_ERROR;
    unlock_self(self);
    return ERR_NEW(ERR_WIFI_TIMEOUT, .timeout_ms = SYS_WIFI_CONNECT_TIMEOUT_MS);
}

err_h sys_wifi_disconnect(sys_wifi_t *self)
{
    if (self == NULL) {
        return ERR_NEW(ERR_WIFI_BAD_ARG);
    }
    if (self->state == SYS_WIFI_STATE_RESET || self->mutex == NULL) {
        return ERR_NEW(ERR_WIFI_BAD_STATE, .state = (uint8_t)self->state);
    }

    ERR_TRY(lock_self(self));

    hw_socket_close_fd(&self->tcp_socket_fd);

    self->is_ip_acquired = false;
    memset(self->ip_address, 0, sizeof(self->ip_address));
    if (self->event_group != NULL) {
        (void)xEventGroupClearBits(self->event_group, SYS_WIFI_EVT_CONNECTED_BIT | SYS_WIFI_EVT_GOT_IP_BIT);
    }

    bool active_session = (self->state == SYS_WIFI_STATE_CONNECTED || self->state == SYS_WIFI_STATE_CONNECTING);
    if (s_hw.owner == self && s_hw.wifi_started && active_session) {
        s_hw.disconnect_requested = true;
        esp_err_t rc = esp_wifi_disconnect();
        if (rc != ESP_OK && rc != ESP_ERR_WIFI_NOT_CONNECT && rc != ESP_ERR_WIFI_NOT_STARTED) {
            self->last_error_code = (int32_t)rc;
            self->state = SYS_WIFI_STATE_ERROR;
            unlock_self(self);
            return ERR_NEW(ERR_WIFI_HW, .esp_err = (int32_t)rc);
        }
        if (self->event_group != NULL) {
            (void)xEventGroupSetBits(self->event_group, SYS_WIFI_EVT_FAIL_BIT);
        }
    }

    if (self->state != SYS_WIFI_STATE_INITIALIZED) {
        self->state = SYS_WIFI_STATE_DISCONNECTED;
    }

    unlock_self(self);
    return NULL;
}

/* ----------------------------------------------------------------------------
 * Operacje na gnieździe sieciowym TCP (Transport strumienia danych)
 * ------------------------------------------------------------------------- */

err_h sys_wifi_socket_open(sys_wifi_t *self, const char *host, uint16_t port)
{
    if (self == NULL || host == NULL || host[0] == '\0' || port == 0u) {
        return ERR_NEW(ERR_WIFI_BAD_ARG);
    }
    if (self->state == SYS_WIFI_STATE_RESET || self->mutex == NULL) {
        return ERR_NEW(ERR_WIFI_BAD_STATE, .state = (uint8_t)self->state);
    }

    ERR_TRY(lock_self(self));

    if (self->state != SYS_WIFI_STATE_CONNECTED || !self->is_ip_acquired ||
        self->tcp_socket_fd != SYS_WIFI_INVALID_SOCKET) {
        uint8_t st = (uint8_t)self->state;
        unlock_self(self);
        return ERR_NEW(ERR_WIFI_BAD_STATE, .state = st);
    }

    unlock_self(self);

    int new_fd = SYS_WIFI_INVALID_SOCKET;
    int32_t err_no = 0;
    bool timed_out = false;
    bool ok = hw_socket_connect(host, port, SYS_WIFI_SOCKET_CONNECT_TIMEOUT_MS, &new_fd, &err_no,
                                &timed_out);

    err_h lock_err = lock_self(self);
    if (lock_err != NULL) {
        hw_socket_close_fd(&new_fd);
        return lock_err;
    }

    if (!ok) {
        self->last_error_code = err_no;
        unlock_self(self);
        if (timed_out) {
            return ERR_NEW(ERR_WIFI_TIMEOUT, .timeout_ms = SYS_WIFI_SOCKET_CONNECT_TIMEOUT_MS);
        }
        return ERR_NEW(ERR_WIFI_SOCKET, .err_no = err_no);
    }

    if (self->state != SYS_WIFI_STATE_CONNECTED || !self->is_ip_acquired ||
        self->tcp_socket_fd != SYS_WIFI_INVALID_SOCKET) {
        uint8_t st = (uint8_t)self->state;
        unlock_self(self);
        hw_socket_close_fd(&new_fd);
        return ERR_NEW(ERR_WIFI_BAD_STATE, .state = st);
    }

    self->tcp_socket_fd = new_fd;
    self->last_error_code = 0;
    unlock_self(self);
    return NULL;
}

err_h sys_wifi_socket_close(sys_wifi_t *self)
{
    if (self == NULL) {
        return ERR_NEW(ERR_WIFI_BAD_ARG);
    }

    if (self->mutex != NULL) {
        ERR_TRY(lock_self(self));
        hw_socket_close_fd(&self->tcp_socket_fd);
        unlock_self(self);
    } else {
        hw_socket_close_fd(&self->tcp_socket_fd);
    }

    return NULL;
}

int sys_wifi_send(sys_wifi_t *self, const uint8_t *data, size_t len)
{
    if (self == NULL) {
        return -1;
    }
    if ((data == NULL && len > 0u) || len > (size_t)INT_MAX) {
        self->last_error_code = EINVAL;
        return -1;
    }

    if (self->mutex == NULL ||
        xSemaphoreTake(self->mutex, pdMS_TO_TICKS(SYS_WIFI_MUTEX_TIMEOUT_MS)) != pdTRUE) {
        self->last_error_code = ETIMEDOUT;
        return -1;
    }

    if (self->state != SYS_WIFI_STATE_CONNECTED || !self->is_ip_acquired ||
        self->tcp_socket_fd == SYS_WIFI_INVALID_SOCKET) {
        self->last_error_code = ENOTCONN;
        unlock_self(self);
        return -1;
    }

    if (len == 0u) {
        unlock_self(self);
        return 0;
    }

    size_t total_sent = 0u;
    while (total_sent < len) {
        ssize_t n = send(self->tcp_socket_fd, &data[total_sent], len - total_sent, 0);
        if (n > 0) {
            total_sent += (size_t)n;
        } else if (n < 0 && errno == EINTR) {
            continue;
        } else {
            int err_no = (n == 0) ? ECONNRESET : errno;
            self->last_error_code = (int32_t)err_no;
            unlock_self(self);
            return -1;
        }
    }

    self->last_error_code = 0;
    unlock_self(self);
    return (int)total_sent;
}

int sys_wifi_receive(sys_wifi_t *self, uint8_t *buf, size_t max_len)
{
    if (self == NULL) {
        return -1;
    }
    if (buf == NULL && max_len > 0u) {
        self->last_error_code = EINVAL;
        return -1;
    }

    if (self->mutex == NULL ||
        xSemaphoreTake(self->mutex, pdMS_TO_TICKS(SYS_WIFI_MUTEX_TIMEOUT_MS)) != pdTRUE) {
        self->last_error_code = ETIMEDOUT;
        return -1;
    }

    if (self->state != SYS_WIFI_STATE_CONNECTED || !self->is_ip_acquired ||
        self->tcp_socket_fd == SYS_WIFI_INVALID_SOCKET) {
        self->last_error_code = ENOTCONN;
        unlock_self(self);
        return -1;
    }

    if (max_len == 0u) {
        unlock_self(self);
        return 0;
    }

    size_t req_len = (max_len > (size_t)INT_MAX) ? (size_t)INT_MAX : max_len;
    ssize_t n = recv(self->tcp_socket_fd, buf, req_len, MSG_DONTWAIT);
    if (n > 0) {
        unlock_self(self);
        return (int)n;
    }

    if (n == 0) {
        self->last_error_code = ECONNRESET;
        unlock_self(self);
        return -1;
    }

    int err_no = errno;
    if (err_no == EAGAIN || err_no == EWOULDBLOCK || err_no == ETIMEDOUT || err_no == EINTR) {
        unlock_self(self);
        return 0;
    }

    self->last_error_code = (int32_t)err_no;
    unlock_self(self);
    return -1;
}

/* ----------------------------------------------------------------------------
 * Funkcje dostępu do danych (Gettery / Accessors)
 * ------------------------------------------------------------------------- */

sys_wifi_state_t sys_wifi_get_state(const sys_wifi_t *self)
{
    if (self == NULL) {
        return SYS_WIFI_STATE_RESET;
    }
    return self->state;
}

bool sys_wifi_is_connected(const sys_wifi_t *self)
{
    return self != NULL && self->state == SYS_WIFI_STATE_CONNECTED;
}

bool sys_wifi_is_ip_acquired(const sys_wifi_t *self)
{
    return self != NULL && self->is_ip_acquired;
}

int32_t sys_wifi_get_last_error(const sys_wifi_t *self)
{
    if (self == NULL) {
        return 0;
    }
    return self->last_error_code;
}

int sys_wifi_get_socket_fd(const sys_wifi_t *self)
{
    if (self == NULL) {
        return SYS_WIFI_INVALID_SOCKET;
    }
    return self->tcp_socket_fd;
}

err_h sys_wifi_get_ip(const sys_wifi_t *self, char *buf, size_t max_len)
{
    if (self == NULL || buf == NULL || max_len == 0u) {
        return ERR_NEW(ERR_WIFI_BAD_ARG);
    }
    if (self->state == SYS_WIFI_STATE_RESET || self->mutex == NULL) {
        return ERR_NEW(ERR_WIFI_BAD_STATE, .state = (uint8_t)self->state);
    }

    ERR_TRY(lock_self(self));

    if (!self->is_ip_acquired || self->ip_address[0] == '\0') {
        uint8_t st = (uint8_t)self->state;
        unlock_self(self);
        return ERR_NEW(ERR_WIFI_BAD_STATE, .state = st);
    }

    size_t needed = strlen(self->ip_address) + 1u;
    if (needed > max_len) {
        unlock_self(self);
        return ERR_NEW(ERR_WIFI_BUF_TOO_SMALL, .needed_len = (uint32_t)needed,
                       .buffer_len = (uint32_t)max_len);
    }

    memcpy(buf, self->ip_address, needed);
    unlock_self(self);
    return NULL;
}

err_h sys_wifi_get_ssid(const sys_wifi_t *self, char *buf, size_t max_len)
{
    if (self == NULL || buf == NULL || max_len == 0u) {
        return ERR_NEW(ERR_WIFI_BAD_ARG);
    }
    if (self->state == SYS_WIFI_STATE_RESET || self->mutex == NULL) {
        return ERR_NEW(ERR_WIFI_BAD_STATE, .state = (uint8_t)self->state);
    }

    ERR_TRY(lock_self(self));

    if (self->state == SYS_WIFI_STATE_RESET || self->ssid[0] == '\0') {
        uint8_t st = (uint8_t)self->state;
        unlock_self(self);
        return ERR_NEW(ERR_WIFI_BAD_STATE, .state = st);
    }

    size_t needed = strlen(self->ssid) + 1u;
    if (needed > max_len) {
        unlock_self(self);
        return ERR_NEW(ERR_WIFI_BUF_TOO_SMALL, .needed_len = (uint32_t)needed,
                       .buffer_len = (uint32_t)max_len);
    }

    memcpy(buf, self->ssid, needed);
    unlock_self(self);
    return NULL;
}

void sys_wifi_set_default(sys_wifi_t *self)
{
    s_hw.default_inst = self;
}

sys_wifi_t *sys_wifi_get_default(void)
{
    return s_hw.default_inst;
}
