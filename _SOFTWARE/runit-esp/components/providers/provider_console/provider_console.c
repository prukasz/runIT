#include <stdbool.h>
#include <stddef.h>
#include <stdio.h>
#include <string.h>

#include "cmd.h"
#include "driver/uart.h"
#include "driver/uart_vfs.h"
#include "errors.h"
#include "kconfig/provider_console.h"
#include "provider_console.h"
#include "sdkconfig.h"
#include "sys_data_provider_driver.h"
#include "sys_uart_codec.h"
#include "utils.h"

#if (defined(CONFIG_ESP_CONSOLE_SECONDARY_USB_SERIAL_JTAG) && CONFIG_ESP_CONSOLE_SECONDARY_USB_SERIAL_JTAG) || \
    (defined(CONFIG_ESP_CONSOLE_USB_SERIAL_JTAG) && CONFIG_ESP_CONSOLE_USB_SERIAL_JTAG)
#define USB_JTAG 1
#include "driver/usb_serial_jtag.h"
#else
#define USB_JTAG 0
#endif

#define CONSOLE_PORT    CONFIG_ESP_CONSOLE_UART_NUM
#define USB_JTAG_TX_BUF 512u                        // the driver's TX buffer: a frame in a few writes
#define USB_JTAG_PIECE  (USB_JTAG_TX_BUF / 2u)      // the longest write the driver takes at once
#define UART_TX_BUF     4096u                       // the console's UART TX buffer: a burst waits there, not here
#define READ_CHUNK      64u
#define READ_WAIT_MS    1u

U_TASK_DEFINE(console_rx_task_h, CONFIG_PROVIDER_CONSOLE_RX_TASK_STACK);
U_TASK_DEFINE(console_tx_task_h, CONFIG_PROVIDER_CONSOLE_TX_TASK_STACK);
U_MUTEX_DEFINE(s_rx_lock);  // a frame goes out of the provider's port under it: remove takes it to forget the provider

typedef struct {
  uint8_t buf[SYS_UART_WIRE_MAX];
  uint32_t len;
  bool overflow;  // longer than any frame: dropped at its 0x00
} line_rx_t;

/** @brief The provider: in the registry's slot. The console's line is static (s_console), made once. */
typedef struct {
  sys_data_provider_t base;
  uint8_t rx_flags;  // CMD_SEND_* of each frame it hears, out of the port
} provider_console_t;

typedef struct {
  provider_console_t* provider;  // the provider now, under s_rx_lock; NULL: none
  uart_port_t uart;
  sys_uart_txq_t txq;  // made once: the console is never removed for good
  line_rx_t uart_rx;
#if USB_JTAG
  line_rx_t usb_rx;
#endif
} console_port_t;

static console_port_t s_console;

/* ----------------------------------------------------------------------------
 * TX: the provider's send only queues the frame; tx_task writes it as the line takes it, the urgent ones first
 * ------------------------------------------------------------------------- */

#if USB_JTAG
// A frame to the USB-Serial-JTAG in pieces the driver takes, until the host stops reading.
static void write_usb(const uint8_t* data, uint32_t len) {
  uint32_t done = 0;
  while (done < len && usb_serial_jtag_is_connected()) {
    const uint32_t piece = len - done < USB_JTAG_PIECE ? len - done : USB_JTAG_PIECE;
    const int n = usb_serial_jtag_write_bytes(data + done, piece, MSEC(CONFIG_PROVIDER_CONSOLE_SEND_WAIT_MS));
    if (n <= 0) {
      return;
    }
    done += (uint32_t)n;
  }
}
#endif

/* The console's UART at its baud rate is far slower than USB: a frame that does not fit its TX buffer now is not
 * written there (its host misses it, as a dropped frame), so a USB host is never held to the UART's pace. */
static void write_out(const console_port_t* p, const uint8_t* data, uint32_t len) {
  size_t room = 0;
  if (uart_get_tx_buffer_free_size(p->uart, &room) == ESP_OK && room >= len) {
    uart_write_bytes(p->uart, data, len);
  }
#if USB_JTAG
  write_usb(data, len);
#endif
}

static void tx_task(void* arg) {
  console_port_t* p = arg;
  while (true) {
    write_out(p, p->txq.line, sys_uart_txq_pop(&p->txq, portMAX_DELAY));
  }
}

// The port's input: the packet into the TX queue with its flags (NOWAIT: no room, dropped at once; else
// CONFIG_PROVIDER_CONSOLE_SEND_WAIT_MS on the sender's task). What the queue does not take is lost.
static void console_in(data_matrix_port_t* self, data_matrix_port_id_t from, uint8_t flags, const uint8_t* data,
                       uint32_t len) {
  (void)self;
  (void)from;
  (void)sys_uart_txq_push(&s_console.txq, (cmd_in_t){.data = data, .len = len}, flags,
                          MSEC(CONFIG_PROVIDER_CONSOLE_SEND_WAIT_MS));
}

/* ----------------------------------------------------------------------------
 * RX: bytes -> the bytes up to each 0x00 -> COBS, CRC16 -> one frame to the provider's user
 * ------------------------------------------------------------------------- */

/* One candidate: decoded, its CRC checked, out of the provider's port whole. Anything else (the ROM's text, a panic,
 * typing, a line hit by noise) fails and is dropped without a word: the host's tool shows those bytes as text. */
static void rx_candidate(console_port_t* p, uint8_t* buf, uint32_t len) {
  const uint32_t n = sys_uart_unframe(buf, len);
  U_MUTEX_GUARD(s_rx_lock);
  provider_console_t* prov = p->provider;
  if (n > 0 && prov != NULL) {
    data_matrix_send(&prov->base.port, prov->rx_flags, buf, n);
  }
}

static void rx_bytes(console_port_t* p, line_rx_t* rx, const uint8_t* data, int count) {
  for (int i = 0; i < count; i++) {
    if (data[i] == 0) {
      if (rx->len > 0 && !rx->overflow) {
        rx_candidate(p, rx->buf, rx->len);
      }
      rx->len = 0;
      rx->overflow = false;
    } else if (rx->len < sizeof(rx->buf)) {
      rx->buf[rx->len++] = data[i];
    } else {
      rx->overflow = true;
    }
  }
}

static void rx_task(void* arg) {
  console_port_t* p = arg;
  uint8_t chunk[READ_CHUNK];
  while (true) {
    // Wake on the first byte from UART0 (at most READ_WAIT_MS), then drain all buffered bytes with zero wait so short
    // frames are never held back by a multi-byte read timeout.
    int n = uart_read_bytes(p->uart, chunk, 1u, MSEC(READ_WAIT_MS));
    if (n > 0) {
      rx_bytes(p, &p->uart_rx, chunk, n);
      size_t avail = 0;
      while (uart_get_buffered_data_len(p->uart, &avail) == ESP_OK && avail > 0) {
        const size_t want = avail < sizeof(chunk) ? avail : sizeof(chunk);
        n = uart_read_bytes(p->uart, chunk, want, 0);
        if (n <= 0) {
          break;
        }
        rx_bytes(p, &p->uart_rx, chunk, n);
      }
    }
#if USB_JTAG
    if (usb_serial_jtag_is_connected()) {
      while ((n = usb_serial_jtag_read_bytes(chunk, sizeof(chunk), 0)) > 0) {
        rx_bytes(p, &p->usb_rx, chunk, n);
      }
    }
#endif
  }
}

/* ----------------------------------------------------------------------------
 * Provider driver registration (SYS_DATA_PROVIDER_TYPE_CONSOLE)
 * ------------------------------------------------------------------------- */

// The console's line is made by the first create and stays: the console is never removed for good.
static err_h console_create(sys_data_provider_t* p, const void* cfg_in) {
  const provider_console_cfg_t* cfg = cfg_in;
  ERR_CHECK(s_console.provider == NULL, ERR_PROV_IN_USE, .provider = (uint8_t)p->port.id);
  if (!uart_is_driver_installed(CONSOLE_PORT)) {
    ERR_TRY_ESP(uart_driver_install(CONSOLE_PORT, CONFIG_PROVIDER_CONSOLE_DRIVER_RX_BUF, UART_TX_BUF, 0, NULL, 0));
    fflush(stdout);
    uart_vfs_dev_use_driver(CONSOLE_PORT);
  }
#if USB_JTAG
  if (!usb_serial_jtag_is_driver_installed()) {
    usb_serial_jtag_driver_config_t usb_cfg = {.tx_buffer_size = USB_JTAG_TX_BUF,
                                               .rx_buffer_size = CONFIG_PROVIDER_CONSOLE_DRIVER_RX_BUF};
    ERR_TRY_ESP(usb_serial_jtag_driver_install(&usb_cfg));
  }
#endif
  s_console.uart = CONSOLE_PORT;
  if (console_tx_task_h == NULL) {
    ERR_CHECK(sys_uart_txq_init(&s_console.txq, CONFIG_PROVIDER_CONSOLE_TX_QUEUE, true), ERR_NO_MEM,
              .size = CONFIG_PROVIDER_CONSOLE_TX_QUEUE);
    U_TASK_START(console_tx_task_h, tx_task, &s_console, CONFIG_PROVIDER_CONSOLE_TX_TASK_PRIO);
    s_console.txq.task = console_tx_task_h;
  }
  provider_console_t* me = (provider_console_t*)p;
  me->rx_flags = cfg->rx_flags;
  p->state |= SYS_DATA_PROVIDER_STATE_WIRED | SYS_DATA_PROVIDER_STATE_FRAMED | SYS_DATA_PROVIDER_STATE_UP;
  {
    U_MUTEX_GUARD(s_rx_lock);
    s_console.provider = me;
  }
  if (console_rx_task_h == NULL) {
    U_TASK_START(console_rx_task_h, rx_task, &s_console, CONFIG_PROVIDER_CONSOLE_RX_TASK_PRIO);
  }
  return NULL;
}

// The provider forgotten after the frame going out now: the RX task never sends out of its port again. The line
// stays (its drivers, its tasks, its queue), for the next create.
static void console_remove(sys_data_provider_t* p) {
  (void)p;
  U_MUTEX_GUARD(s_rx_lock);
  s_console.provider = NULL;
}

SYS_DATA_PROVIDER_TYPE_DEFINE(SYS_DATA_PROVIDER_TYPE_CONSOLE, provider_console_cfg_t, provider_console_t,
                              console_create, console_remove, console_in, NULL, 0)
