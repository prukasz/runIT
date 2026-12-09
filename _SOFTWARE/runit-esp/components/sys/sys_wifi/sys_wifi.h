/**
 * @file sys_wifi.h
 * @brief The board's Wi-Fi station (SYS_WIFI.MD), one per board: the network it joins, kept joined while wanted (it
 * reconnects by itself). Sockets over it: sys_tcp.h.
 */
#pragma once

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#include "sys_wifi_errors.h"

/** @brief The most bytes of an SSID, its NUL included (32 + 1, IEEE 802.11). */
#define SYS_WIFI_SSID_MAX 33u

/** @brief The most bytes of a password, its NUL included (64 + 1, WPA2). */
#define SYS_WIFI_PASSWORD_MAX 65u

/** @brief The most bytes of an IPv4 address as text, its NUL included. */
#define SYS_WIFI_IP_MAX 16u

//#ref-enum @alias Wi-Fi state
typedef enum sys_wifi_state {
    SYS_WIFI_STATE_OFF = 0,     //@alias Off @description Not wanted: the radio is stopped
    SYS_WIFI_STATE_CONNECTING,  //@alias Connecting @description Wanted: joining the network or waiting for its IP
    SYS_WIFI_STATE_CONNECTED    //@alias Connected @description Joined, with an IPv4 address
} sys_wifi_state_t;

/** @brief Starts the driver (the radio stays off until sys_wifi_connect). Once, at boot. */
err_h sys_wifi_init(void);

/**
 * @brief Sets the network: `ssid` 1..32 characters, `password` 0..64 ("" = an open network). When connected or
 * connecting, it joins the new network at once.
 * @return ERR_WIFI_BAD_ARG for a length out of range, else the driver's error.
 */
err_h sys_wifi_configure(const char *ssid, const char *password);

/**
 * @brief Wants the network joined: starts joining and returns at once. Kept joined from then on: after a drop or a
 * failed try it tries again every CONFIG_SYS_WIFI_RETRY_MS, until sys_wifi_disconnect.
 * @return ERR_WIFI_BAD_STATE when no network is set, else the driver's error.
 */
err_h sys_wifi_connect(void);

/** @brief Wants the network left: the radio stops. A socket over it is its owner's to close. */
err_h sys_wifi_disconnect(void);

sys_wifi_state_t sys_wifi_get_state(void);

/** @brief Whether the board is on the network with an IPv4 address (SYS_WIFI_STATE_CONNECTED). */
bool sys_wifi_is_connected(void);

/** @brief The last reason the network was lost (`wifi_err_reason_t`) or the driver's error; 0 once joined. */
int32_t sys_wifi_get_last_error(void);

/** @brief The IPv4 address as text, "" when not connected. */
err_h sys_wifi_get_ip(char *buf, size_t max_len);

/** @brief The network's SSID, "" when none is set. */
err_h sys_wifi_get_ssid(char *buf, size_t max_len);
