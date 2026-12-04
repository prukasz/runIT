#pragma once

/**
 * @file board_id.h
 * @brief The board's identity (BOARD_ID.MD): its id (its place in the project, the header's src: CMD_SRC_*), kept in
 * the store, taken by board_id_apply once saved; its boot id (random per boot); its firmware's build. What is this
 * chip's (the random number, the firmware's description) is esp/.
 * @usage ERR_TRY(board_id_init());
 *        hdr.src = board_id();
 */

#include <stdbool.h>
#include <stdint.h>

#include "errors.h"

#ifdef __cplusplus
extern "C" {
#endif

/**
 * @brief Reads the board's id from the store (CONFIG_BOARD_ID_DEFAULT when none is kept) and draws the boot id. Boot,
 * after nvs_store_init of the default partition, before anything reads them.
 * @return NULL; the store's error (the id is the default then)
 */
MUST_USE err_h board_id_init(void);

/** @brief The board's id: CMD_SRC_NONE (none given) or CMD_SRC_BOARD_FIRST..CMD_SRC_BOARD_LAST. */
uint8_t board_id(void);

/**
 * @brief Keeps the board's id in the store: it is the board's from board_id_apply (or the next start).
 * @param[in] id CMD_SRC_NONE, or CMD_SRC_BOARD_FIRST..CMD_SRC_BOARD_LAST
 * @return NULL; ERR_BAD_ARG, the store's error
 */
MUST_USE err_h board_id_save(uint8_t id);

/** @brief Whether a saved id waits to be taken (board_id_apply). */
bool board_id_pending(void);

/**
 * @brief Takes the saved id: board_id() is it from here. The sessions call it (SYS_SESSION.MD "A new id"), so who has the
 * id hears it changed.
 */
void board_id_apply(void);

/** @brief Random per boot: a peer that sees a new one knows the board restarted. */
uint32_t board_boot_id(void);

/** @brief The firmware's build: the first 4 bytes of its ELF's SHA-256 (whether two boards run the same build). */
uint32_t board_build_id(void);

#ifdef __cplusplus
}
#endif
