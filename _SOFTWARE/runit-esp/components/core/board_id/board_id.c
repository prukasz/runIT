/**
 * @file board_id.c
 * @brief The board's identity (board_id.h), with no implementation in it: the id through the store, the boot id and the
 * build from this chip's part (internal/board_id_port.h, esp/).
 */

#include "board_id.h"

#include <stdbool.h>
#include <string.h>

#include "board_id_port.h"
#include "cmd.h"
#include "freertos/FreeRTOS.h"
#include "kconfig/board_id.h"
#include "nvs_store.h"

#define PARTITION "nvs"
#define NAMESPACE "board_id"
#define KEY_ID    "id"
#define KEY_NAME  "name"

static portMUX_TYPE s_lock = portMUX_INITIALIZER_UNLOCKED;

static struct {
  uint8_t id;
  uint8_t saved;  // the store's: the id once board_id_apply takes it
  char name[BOARD_NAME_SIZE];
  char saved_name[BOARD_NAME_SIZE];  // the store's: the name once board_id_apply takes it
  uint32_t boot_id;
  uint32_t build_id;
} s_board;

static bool id_ok(uint8_t id) {
  return id == CMD_SRC_NONE || (id >= CMD_SRC_BOARD_FIRST && id <= CMD_SRC_BOARD_LAST);
}

// 1..15 printable ASCII characters, with its NUL inside the buffer.
static bool name_ok(const char* name) {
  for (uint32_t i = 0; i < BOARD_NAME_SIZE; i++) {
    if (name[i] == '\0') {
      return i > 0;
    }
    if (name[i] < ' ' || name[i] > '~') {
      return false;
    }
  }
  return false;  // no NUL inside the buffer
}

static void name_set(char* to, const char* from) {
  memset(to, 0, BOARD_NAME_SIZE);
  strncpy(to, from, BOARD_NAME_SIZE - 1u);
}

err_h board_id_init(void) {
  s_board.id = s_board.saved = CONFIG_BOARD_ID_DEFAULT;
  name_set(s_board.name, CONFIG_BOARD_NAME_DEFAULT);
  name_set(s_board.saved_name, CONFIG_BOARD_NAME_DEFAULT);
  s_board.boot_id = board_id_port_random();
  s_board.build_id = board_id_port_build();
  nvs_store_ns_t ns = 0;
  ERR_TRY(nvs_store_open(PARTITION, NAMESPACE, &ns));
  uint8_t id = 0;
  uint32_t len = sizeof(id);
  err_h err = nvs_store_get(ns, KEY_ID, &id, &len);
  if (err != NULL && err_tag(err) == ERR_NVS_NOT_FOUND) {
    err_free(err);  // none kept: the default
  } else {
    ERR_TRY(err);
    s_board.id = s_board.saved = len == sizeof(id) && id_ok(id) ? id : s_board.id;
  }
  char name[BOARD_NAME_SIZE] = {0};
  len = sizeof(name);
  err = nvs_store_get(ns, KEY_NAME, name, &len);
  if (err != NULL && err_tag(err) == ERR_NVS_NOT_FOUND) {
    err_free(err);
    return NULL;
  }
  ERR_TRY(err);
  if (len <= sizeof(name) && name_ok(name)) {  // one that is not a name is the default's
    name_set(s_board.name, name);
    name_set(s_board.saved_name, name);
  }
  return NULL;
}

uint8_t board_id(void) {
  return s_board.id;
}

void board_name(char out[BOARD_NAME_SIZE]) {
  portENTER_CRITICAL(&s_lock);
  memcpy(out, s_board.name, BOARD_NAME_SIZE);
  portEXIT_CRITICAL(&s_lock);
}

err_h board_id_save(uint8_t id, const char* name) {
  ERR_CHECK(id_ok(id), ERR_BAD_ARG);
  char next[BOARD_NAME_SIZE] = {0};
  if (name[0] == '\0') {
    name_set(next, CONFIG_BOARD_NAME_DEFAULT);
  } else {
    ERR_CHECK(name_ok(name), ERR_BAD_ARG);
    name_set(next, name);
  }
  nvs_store_ns_t ns = 0;
  ERR_TRY(nvs_store_open(PARTITION, NAMESPACE, &ns));
  ERR_TRY(nvs_store_set(ns, KEY_ID, &id, sizeof(id)));
  ERR_TRY(nvs_store_set(ns, KEY_NAME, next, (uint32_t)strlen(next) + 1u));
  s_board.saved = id;
  name_set(s_board.saved_name, next);
  return NULL;
}

bool board_id_pending(void) {
  return s_board.saved != s_board.id || strcmp(s_board.saved_name, s_board.name) != 0;
}

void board_id_apply(void) {
  portENTER_CRITICAL(&s_lock);
  s_board.id = s_board.saved;
  memcpy(s_board.name, s_board.saved_name, BOARD_NAME_SIZE);
  portEXIT_CRITICAL(&s_lock);
}

uint32_t board_boot_id(void) {
  return s_board.boot_id;
}

uint32_t board_build_id(void) {
  return s_board.build_id;
}
