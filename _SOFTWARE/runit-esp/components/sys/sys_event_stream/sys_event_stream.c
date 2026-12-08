#include "sys_event_stream.h"

#include <string.h>

#include "cmd.h"
#include "kconfig/sys_event_stream.h"
#include "sys_session_events.h"
#include "utils.h"

static void events_in(data_matrix_port_t* self, data_matrix_port_id_t from, uint8_t flags, const uint8_t* data,
                      uint32_t len);

static data_matrix_port_t s_events = {.id = DATA_MATRIX_PORT(DATA_MATRIX_PORT_MODULE, MODULE_ID_SYS_EVENT),
                                      .in = events_in};

/* The keys peers follow: a slot is used while its owner is not 0 (no peer is 0: a board or a client). */
typedef struct {
  uint8_t owner;
  sys_event_key_t filter;
} follow_t;

static follow_t s_follow[CONFIG_SYS_EVENT_STREAM_FOLLOW_MAX];
U_MUTEX_DEFINE(s_follow_mutex);

static bool same_key(const sys_event_key_t* a, const sys_event_key_t* b) {
  return a->tag == b->tag && a->source == b->source && a->channel == b->channel;
}

err_h sys_event_stream_follow(uint8_t owner, const sys_event_key_t* filter) {
  ERR_CHECK(owner != 0u, ERR_BAD_ARG);
  U_MUTEX_GUARD(s_follow_mutex);
  follow_t* free_slot = NULL;
  for (uint32_t i = 0; i < ARRAY_LEN(s_follow); i++) {
    if (s_follow[i].owner == owner && same_key(&s_follow[i].filter, filter)) {
      return NULL;
    }
    if (s_follow[i].owner == 0u && free_slot == NULL) {
      free_slot = &s_follow[i];
    }
  }
  ERR_CHECK(free_slot != NULL, ERR_FULL, .max = CONFIG_SYS_EVENT_STREAM_FOLLOW_MAX);
  *free_slot = (follow_t){.owner = owner, .filter = *filter};
  return NULL;
}

void sys_event_stream_unfollow(uint8_t owner, const sys_event_key_t* filter) {
  U_MUTEX_GUARD(s_follow_mutex);
  for (uint32_t i = 0; i < ARRAY_LEN(s_follow); i++) {
    if (s_follow[i].owner == owner && same_key(&s_follow[i].filter, filter)) {
      s_follow[i].owner = 0u;
    }
  }
}

static bool followed(const sys_event_t* event) {
  U_MUTEX_GUARD(s_follow_mutex);
  for (uint32_t i = 0; i < ARRAY_LEN(s_follow); i++) {
    if (s_follow[i].owner != 0u && sys_event_match(&s_follow[i].filter, event)) {
      return true;
    }
  }
  return false;
}

// The events that matter to the user and the ones a peer follows, out as they are, [hdr PUSH urgent,
// MODULE_ID_SYS_EVENT][sys_event_t]: the port is told nothing of the event's module. NOWAIT: an event never waits for
// a line.
static err_h on_event(const sys_event_t* event, void* ctx) {
  (void)ctx;
  const uint32_t len = (uint32_t)(sizeof(*event) + event->len);
  if (len > CMD_DATA_MAX || ((event->flags & SYS_EVENT_NOTIFY) == 0u && !followed(event))) {
    return NULL;
  }
  data_matrix_push(&s_events, CMD_SEND_URGENT, NULL, 0, event, len);
  return NULL;
}

// A session ended (SESSION_EV_GONE, the peer is the event's source): the keys it followed go with it.
static err_h on_gone(const sys_event_t* event, void* ctx) {
  (void)ctx;
  U_MUTEX_GUARD(s_follow_mutex);
  for (uint32_t i = 0; i < ARRAY_LEN(s_follow); i++) {
    if (s_follow[i].owner == (uint8_t)event->key.source) {
      s_follow[i].owner = 0u;
    }
  }
  return NULL;
}

// A sys_event_t from another board: only passed on, to every port linked from EVENTS but the one it came from (the
// app's session). Never published here: its source and channel are that board's own numbers, which mean nothing to
// this board's listeners; a remote device's events reach them by sys_device_remote, as the local alias's.
static void events_in(data_matrix_port_t* self, data_matrix_port_id_t from, uint8_t flags, const uint8_t* data,
                      uint32_t len) {
  sys_event_t event;
  if (len < CMD_HEAD + sizeof(event)) {
    return;
  }
  memcpy(&event, data + CMD_HEAD, sizeof(event));
  if (len != CMD_HEAD + sizeof(event) + event.len) {
    return;
  }
  data_matrix_send_except(self, from, flags, data, len);
}

// Before app_main: the port, the listener that sends the events out of it (every event, first: the notify ones and
// the followed ones go), and the sessions' end.
__attribute__((constructor)) static void stream_start(void) {
  err_boot(data_matrix_register(&s_events));
  uint16_t handle = 0;
  err_boot(sys_event_subscribe(
      (sys_event_key_t){.tag = SYS_EVENT_ANY_TAG, .source = SYS_EVENT_ANY_SOURCE, .channel = SYS_EVENT_ANY_CHANNEL},
      on_event, NULL, SYS_EVENT_RUN_FIRST, &handle));
  err_boot(sys_event_subscribe(SESSION_GONE_FILTER, on_gone, NULL, SYS_EVENT_RUN_INLINE, &handle));
}
