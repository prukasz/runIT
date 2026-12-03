#include "sys_event_stream_router.h"

#include "router_queue.h"
#include "sys_event_stream.h"

ROUTER_WRITE(EVENT_STREAM, OP_FOLLOW) {
  const cmd_req_t* origin = router_origin();
  ERR_CHECK(origin != NULL, ERR_BAD_ARG);
  return sys_event_stream_follow(origin->src, args);
}

ROUTER_WRITE(EVENT_STREAM, OP_UNFOLLOW) {
  const cmd_req_t* origin = router_origin();
  ERR_CHECK(origin != NULL, ERR_BAD_ARG);
  sys_event_stream_unfollow(origin->src, args);
  return NULL;
}

static const router_op_t k_ops[] = {
    ROUTER_ENTRY_W(EVENT_STREAM, OP_FOLLOW),
    ROUTER_ENTRY_W(EVENT_STREAM, OP_UNFOLLOW),
};

ROUTER_MODULE(sys_event_stream_router, k_ops)
ROUTER_MODULE_REGISTER(MODULE_ID_SYS_EVENT, sys_event_stream_router)
