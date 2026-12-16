/* The VM's logic blocks (core/), each in a program loaded through the VM's router and run a pass at a time in scan
 * mode: a pass is VMH_NOTICE_MS of idle time and step_ms (10) of program time, so the timed blocks see time move only
 * when a test runs a pass. The device blocks need a device behind them and are tested on the board. */
#include <math.h>

#include "board_time.h"
#include "esp_random.h"
#include "host_mocks.h"
#include "sys_event.h"
#include "vm_blocks.h"
/* The blocks are one source each (VM_BLOCKS.MD): the test builds them from their state structs, so it holds them. */
#include "vm_block_action.c"
#include "vm_block_clock.c"
#include "vm_block_clone.c"
#include "vm_block_counter.c"
#include "vm_block_edge.c"
#include "vm_block_expr.c"
#include "vm_block_expr_bit.c"
#include "vm_block_for.c"
#include "vm_block_if.c"
#include "vm_block_increment.c"
#include "vm_block_iterate.c"
#include "vm_block_latch.c"
#include "vm_block_map.c"
#include "vm_block_mqtt_recv.c"
#include "vm_block_mqtt_send.c"
#include "vm_block_on_event.c"
#include "vm_block_periodic.c"
#include "vm_block_random.c"
#include "vm_block_set.c"
#include "vm_block_show_screen.c"
#include "vm_block_switch.c"
#include "vm_block_timer.c"
#include "vm_expr_core.h"
#include "vm_host.h"

/* The run-action request of the ACTION block (sys_actions is above the test's reach): what was asked, how often. */
static uint32_t s_action, s_actions;
err_h sys_actions_request(uint32_t id, bool urgent) {
  (void)urgent;
  s_action = id;
  s_actions++;
  return NULL;
}

/* The SHOW of the Show screen block (vm_screen_adapter is the test's): which screen, how often. */
static uint8_t s_screen;
static uint32_t s_shows;
err_h vm_screen_adapter_show(uint8_t screen_id) {
  s_screen = screen_id;
  s_shows++;
  return NULL;
}

/* Mock of sys_mqtt_link for MQTT_SEND and MQTT_RECV host tests. */
static uint8_t s_mqtt_tx_channel;
static char s_mqtt_tx_buf[SYS_MQTT_LINK_RX_MAX + 1u];
static size_t s_mqtt_tx_len;
static uint32_t s_mqtt_tx_count;
static bool s_mqtt_offline;

static uint8_t s_mqtt_rx_channel;
static uint8_t s_mqtt_rx_buf[SYS_MQTT_LINK_RX_MAX];
static size_t s_mqtt_rx_len;
static uint32_t s_mqtt_rx_seq;

err_h sys_mqtt_link_send(uint8_t id, const uint8_t* data, uint32_t len, uint8_t flags, uint32_t wait_ms) {
  (void)flags;
  (void)wait_ms;
  if (s_mqtt_offline) {
    return ERR_NEW(ERR_MQTT_NOT_CONNECTED);
  }
  s_mqtt_tx_channel = id;
  s_mqtt_tx_len = len < SYS_MQTT_LINK_RX_MAX ? (size_t)len : SYS_MQTT_LINK_RX_MAX;
  memcpy(s_mqtt_tx_buf, data, s_mqtt_tx_len);
  s_mqtt_tx_buf[s_mqtt_tx_len] = '\0';
  s_mqtt_tx_count++;
  return NULL;
}

bool sys_mqtt_link_poll_rx(uint8_t id, uint32_t* seq, uint8_t* buf, size_t max_len, size_t* out_len) {
  if (id != s_mqtt_rx_channel || s_mqtt_rx_seq == 0u || *seq == s_mqtt_rx_seq) {
    return false;
  }
  size_t n = s_mqtt_rx_len < max_len ? s_mqtt_rx_len : max_len;
  memcpy(buf, s_mqtt_rx_buf, n);
  *out_len = n;
  *seq = s_mqtt_rx_seq;
  return true;
}

static void mqtt_inject_rx(uint8_t channel, const char* text) {
  s_mqtt_rx_channel = channel;
  s_mqtt_rx_len = strlen(text);
  if (s_mqtt_rx_len > SYS_MQTT_LINK_RX_MAX) {
    s_mqtt_rx_len = SYS_MQTT_LINK_RX_MAX;
  }
  memcpy(s_mqtt_rx_buf, text, s_mqtt_rx_len);
  s_mqtt_rx_seq++;
}

void setUp(void) {
  vmh_clean();
  s_action = 0;
  s_actions = 0;
  s_screen = 0;
  s_shows = 0;
  s_mqtt_tx_channel = 0;
  s_mqtt_tx_buf[0] = '\0';
  s_mqtt_tx_len = 0;
  s_mqtt_tx_count = 0;
  s_mqtt_offline = false;
  s_mqtt_rx_channel = 0;
  s_mqtt_rx_len = 0;
  s_mqtt_rx_seq = 0;
}

void tearDown(void) {
  err_free(vmh_op(VM_OP_RESET, NULL, 0));
  host_ms(VMH_NOTICE_MS);
}

/* ---- Helpers ---- */

/* An expression's state: the header, the constants, the code. Its length. */
typedef struct {
  uint8_t bytes[64] __attribute__((aligned(4)));
  uint16_t len;
} expr_t;

static void expr(expr_t* e, const vm_expr_k_t* k, uint8_t nk, const uint8_t* code, uint16_t code_len) {
  const vm_expr_code_t head = {.const_cnt = nk, .code_len = code_len};
  memset(e, 0, sizeof(*e));
  memcpy(e->bytes, &head, sizeof(head));
  memcpy(e->bytes + sizeof(head), k, (size_t)nk * sizeof(*k));
  memcpy(e->bytes + sizeof(head) + (size_t)nk * sizeof(*k), code, code_len);
  e->len = (uint16_t)vm_expr_size(nk, code_len);
}

static uint16_t expr_block(vmh_prog_t* p, uint8_t type, const expr_t* e, uint8_t nin, const uint16_t* in, uint16_t out,
                           uint16_t eno) {
  vmh_blk_t b = {.type = type, .nin = nin, .nout = 1, .out = {out}, .state = e->bytes, .state_len = e->len,
                 .has_eno = eno != VM_ID_NONE, .eno = eno};
  memcpy(b.in, in, (size_t)nin * sizeof(*in));
  return vmh_block(p, &b);
}

/* ---- EXPR, EXPR_BIT ---- */

static void test_expr_computes_its_formula_every_pass(void) {
  vmh_prog_t p;
  vmh_init(&p);
  const uint16_t a = vmh_f(&p, 3.0f), b = vmh_f(&p, 4.0f), y = vmh_f(&p, 0.0f), eno = vmh_b(&p, false);
  const vm_expr_k_t k[] = {{.f = 2.0f}};
  const uint8_t code[] = {VM_EXPR_IN, 0, VM_EXPR_IN, 1, VM_EXPR_ADD, VM_EXPR_K, 0, VM_EXPR_MUL};  // (a + b) * 2
  expr_t e;
  expr(&e, k, 1, code, sizeof(code));
  const uint16_t in[] = {vmh_pin(&p, a), vmh_pin(&p, b)};
  expr_block(&p, VM_BLK_EXPR, &e, 2, in, y, eno);
  vmh_start_scan(&p);

  vmh_pass();
  TEST_ASSERT_EQUAL_FLOAT(14.0f, vmh_get_f(y, 0));
  TEST_ASSERT_TRUE(vmh_get_b(eno));
  TEST_ASSERT_NULL(vmh_write_f(b, -1.0f));
  vmh_pass();
  TEST_ASSERT_EQUAL_FLOAT(4.0f, vmh_get_f(y, 0));
}

static void test_expr_division_by_zero_reports_once_and_keeps_the_result(void) {
  vmh_prog_t p;
  vmh_init(&p);
  const uint16_t a = vmh_f(&p, 6.0f), b = vmh_f(&p, 2.0f), y = vmh_f(&p, 0.0f), eno = vmh_b(&p, false);
  const uint8_t code[] = {VM_EXPR_IN, 0, VM_EXPR_IN, 1, VM_EXPR_DIV};
  expr_t e;
  expr(&e, NULL, 0, code, sizeof(code));
  const uint16_t in[] = {vmh_pin(&p, a), vmh_pin(&p, b)};
  expr_block(&p, VM_BLK_EXPR, &e, 2, in, y, eno);
  vmh_start_scan(&p);
  vmh_pass();
  TEST_ASSERT_EQUAL_FLOAT(3.0f, vmh_get_f(y, 0));

  TEST_ASSERT_NULL(vmh_write_f(b, 0.0f));
  vmh_passes(3);
  TEST_ASSERT_EQUAL_FLOAT(3.0f, vmh_get_f(y, 0));
  TEST_ASSERT_FALSE(vmh_get_b(eno));
  TEST_ASSERT_EQUAL_UINT32(1, vmh_errors_with(ERR_VM_EXPR_MATH));

  TEST_ASSERT_NULL(vmh_write_f(b, 3.0f));
  vmh_pass();
  TEST_ASSERT_EQUAL_FLOAT(2.0f, vmh_get_f(y, 0));
  TEST_ASSERT_TRUE(vmh_get_b(eno));
}

static void test_expr_code_that_underflows_the_stack_rejects_the_program(void) {
  vmh_prog_t p;
  vmh_init(&p);
  const uint16_t a = vmh_f(&p, 1.0f), y = vmh_f(&p, 0.0f);
  const uint8_t code[] = {VM_EXPR_IN, 0, VM_EXPR_ADD};  // ADD with one value on the stack
  expr_t e;
  expr(&e, NULL, 0, code, sizeof(code));
  const uint16_t in[] = {vmh_pin(&p, a)};
  expr_block(&p, VM_BLK_EXPR, &e, 1, in, y, VM_ID_NONE);
  TEST_ASSERT_TRUE(vmh_has(vmh_load(&p), ERR_VM_BLK_BAD_SHAPE));
  TEST_ASSERT_EQUAL_UINT32(1, vmh_errors_with(ERR_VM_EXPR_BAD_CODE));
}

static void test_expr_bit_works_on_u32(void) {
  vmh_prog_t p;
  vmh_init(&p);
  const uint16_t a = vmh_u32(&p, 0xF0u), y = vmh_u32(&p, 0);
  const vm_expr_k_t k[] = {{.u = 0x0Fu}, {.u = 4u}};
  const uint8_t code[] = {VM_BIT_IN, 0, VM_BIT_K, 0, VM_BIT_OR, VM_BIT_K, 1, VM_BIT_SHL};  // (a | 0x0F) << 4
  expr_t e;
  expr(&e, k, 2, code, sizeof(code));
  const uint16_t in[] = {vmh_pin(&p, a)};
  expr_block(&p, VM_BLK_EXPR_BIT, &e, 1, in, y, VM_ID_NONE);
  vmh_start_scan(&p);
  vmh_pass();
  TEST_ASSERT_EQUAL_HEX32(0xFF0u, vmh_get_u32(y, 0));
}

/* ---- IF, SWITCH ---- */

static void test_if_drives_one_of_its_two_gates_by_its_condition(void) {
  vmh_prog_t p;
  vmh_init(&p);
  const uint16_t cond = vmh_b(&p, true), yes = vmh_b(&p, false), no = vmh_b(&p, false);
  const uint8_t code[] = {VM_EXPR_IN, 0};  // in0: the plain condition
  expr_t e;
  expr(&e, NULL, 0, code, sizeof(code));
  const vmh_blk_t b = {.type = VM_BLK_IF, .nin = 1, .in = {vmh_pin(&p, cond)}, .nout = 2, .out = {yes, no},
                       .state = e.bytes, .state_len = e.len};
  vmh_block(&p, &b);
  vmh_start_scan(&p);

  vmh_pass();
  TEST_ASSERT_TRUE(vmh_get_b(yes));
  TEST_ASSERT_FALSE(vmh_get_b(no));
  TEST_ASSERT_NULL(vmh_write_b(cond, false));
  vmh_pass();
  TEST_ASSERT_FALSE(vmh_get_b(yes));
  TEST_ASSERT_TRUE(vmh_get_b(no));
}

static void test_if_with_a_formula_routes_by_its_value(void) {
  vmh_prog_t p;
  vmh_init(&p);
  const uint16_t a = vmh_f(&p, 5.0f), b = vmh_f(&p, 3.0f), yes = vmh_b(&p, false), no = vmh_b(&p, false);
  const uint8_t code[] = {VM_EXPR_IN, 0, VM_EXPR_IN, 1, VM_EXPR_GT};  // a > b
  expr_t e;
  expr(&e, NULL, 0, code, sizeof(code));
  const vmh_blk_t blk = {.type = VM_BLK_IF, .nin = 2, .in = {vmh_pin(&p, a), vmh_pin(&p, b)}, .nout = 2,
                         .out = {yes, no}, .state = e.bytes, .state_len = e.len};
  vmh_block(&p, &blk);
  vmh_start_scan(&p);

  vmh_pass();
  TEST_ASSERT_TRUE(vmh_get_b(yes));
  TEST_ASSERT_FALSE(vmh_get_b(no));
  TEST_ASSERT_NULL(vmh_write_f(b, 7.0f));
  vmh_pass();
  TEST_ASSERT_FALSE(vmh_get_b(yes));
  TEST_ASSERT_TRUE(vmh_get_b(no));
}

static void test_if_with_a_formula_of_an_unwired_input_rejects_the_program(void) {
  vmh_prog_t p;
  vmh_init(&p);
  const uint16_t yes = vmh_b(&p, false), no = vmh_b(&p, false);
  const uint8_t code[] = {VM_EXPR_IN, 0};
  expr_t e;
  expr(&e, NULL, 0, code, sizeof(code));
  const vmh_blk_t blk = {.type = VM_BLK_IF, .nin = 1, .in = {VM_ID_NONE}, .nout = 2, .out = {yes, no},
                         .state = e.bytes, .state_len = e.len};
  vmh_block(&p, &blk);
  TEST_ASSERT_TRUE(vmh_has(vmh_load(&p), ERR_VM_BLK_BAD_SHAPE));
}

static void test_switch_drives_the_selected_case_and_none_out_of_range(void) {
  vmh_prog_t p;
  vmh_init(&p);
  const uint16_t sel = vmh_i32(&p, 2), eno = vmh_b(&p, false);
  const uint16_t c0 = vmh_b(&p, false), c1 = vmh_b(&p, false), c2 = vmh_b(&p, false);
  const vmh_blk_t b = {.type = VM_BLK_SWITCH, .nin = 1, .in = {vmh_pin(&p, sel)}, .nout = 3, .out = {c0, c1, c2},
                       .has_eno = true, .eno = eno};
  vmh_block(&p, &b);
  vmh_start_scan(&p);

  vmh_pass();
  TEST_ASSERT_FALSE(vmh_get_b(c0));
  TEST_ASSERT_FALSE(vmh_get_b(c1));
  TEST_ASSERT_TRUE(vmh_get_b(c2));
  TEST_ASSERT_TRUE(vmh_get_b(eno));

  const int32_t five = 5;
  TEST_ASSERT_NULL(vmh_write(sel, 0, &five, sizeof(five)));
  vmh_pass();
  TEST_ASSERT_FALSE(vmh_get_b(c2));
  TEST_ASSERT_FALSE(vmh_get_b(eno));
}

/* ---- SET, CLONE ---- */

static void test_set_copies_its_source_while_enabled(void) {
  vmh_prog_t p;
  vmh_init(&p);
  const uint16_t src = vmh_f(&p, 2.5f), dst = vmh_f(&p, 0.0f), en = vmh_b(&p, false);
  const vm_block_set_data_t d = {0};
  const vmh_blk_t b = {.type = VM_BLK_SET, .nin = 2, .in = {vmh_pin(&p, src), vmh_pin(&p, dst)}, .nen = 1,
                       .en = {vmh_pin(&p, en)}, .state = &d, .state_len = sizeof(d)};
  vmh_block(&p, &b);
  vmh_start_scan(&p);

  vmh_pass();
  TEST_ASSERT_EQUAL_FLOAT(0.0f, vmh_get_f(dst, 0));
  TEST_ASSERT_NULL(vmh_write_b(en, true));
  vmh_pass();
  TEST_ASSERT_EQUAL_FLOAT(2.5f, vmh_get_f(dst, 0));
}

static void test_set_without_a_source_writes_its_constant_converted(void) {
  vmh_prog_t p;
  vmh_init(&p);
  const uint16_t dst = vmh_i32(&p, 0);
  const vm_block_set_data_t d = {.value = 7.6f};
  const vmh_blk_t b = {.type = VM_BLK_SET, .nin = 2, .in = {VM_ID_NONE, vmh_pin(&p, dst)}, .state = &d,
                       .state_len = sizeof(d)};
  vmh_block(&p, &b);
  vmh_start_scan(&p);
  vmh_pass();
  TEST_ASSERT_EQUAL_INT32(8, vmh_get_i32(dst, 0));  // rounded
}

static void test_set_with_a_constant_that_is_not_finite_rejects_the_program(void) {
  vmh_prog_t p;
  vmh_init(&p);
  const uint16_t dst = vmh_f(&p, 0.0f);
  const vm_block_set_data_t d = {.value = NAN};
  const vmh_blk_t b = {.type = VM_BLK_SET, .nin = 2, .in = {VM_ID_NONE, vmh_pin(&p, dst)}, .state = &d,
                       .state_len = sizeof(d)};
  vmh_block(&p, &b);
  TEST_ASSERT_TRUE(vmh_has(vmh_load(&p), ERR_VM_BLK_BAD_SHAPE));
}

static void test_clone_builds_a_copy_once_then_refills_it_in_place(void) {
  vmh_prog_t p;
  vmh_init(&p);
  const uint16_t src = vmh_obj(&p, VM_OBJ_F, 3, VM_OBJ_F_MUTABLE, NULL);
  const float v[3] = {1.0f, 2.0f, 3.0f};
  vmh_data(&p, src, 0, v, sizeof(v));
  const uint16_t cell = vmh_obj(&p, VM_OBJ_PTR, 1, VM_OBJ_F_MUTABLE, NULL);
  const vmh_blk_t b = {.type = VM_BLK_CLONE, .nin = 2, .in = {vmh_pin(&p, src), vmh_pin(&p, cell)}};
  vmh_block(&p, &b);
  vmh_start_scan(&p);

  vmh_pass();
  vm_obj_h copy;
  memcpy(&copy, vmh_object(cell)->payload, sizeof(copy));
  TEST_ASSERT_NOT_NULL(copy);
  TEST_ASSERT_EQUAL_UINT16(3, vm_obj_get_items_cnt(copy));
  float got[3];
  memcpy(got, copy->payload, sizeof(got));
  TEST_ASSERT_EQUAL_FLOAT_ARRAY(v, got, 3);

  const float nine = 9.0f;
  TEST_ASSERT_NULL(vmh_write(src, 1, &nine, sizeof(nine)));
  vmh_pass();
  vm_obj_h again;
  memcpy(&again, vmh_object(cell)->payload, sizeof(again));
  TEST_ASSERT_EQUAL_PTR(copy, again);
  memcpy(got, copy->payload, sizeof(got));
  TEST_ASSERT_EQUAL_FLOAT(9.0f, got[1]);
}

/* ---- INCREMENT ---- */

static void increment(vmh_prog_t* p, const vm_block_increment_data_t* d, uint16_t var_acc, uint16_t by, uint16_t en,
                      uint16_t eno) {
  const vmh_blk_t b = {.type = VM_BLK_INCREMENT, .nin = 2, .in = {var_acc, by}, .nen = en != VM_ID_NONE ? 1 : 0,
                       .en = {en}, .state = d, .state_len = sizeof(*d), .has_eno = eno != VM_ID_NONE, .eno = eno};
  vmh_block(p, &b);
}

static void test_increment_adds_its_step_on_every_enabled_pass(void) {
  vmh_prog_t p;
  vmh_init(&p);
  const uint16_t x = vmh_f(&p, 1.0f), en = vmh_b(&p, false), eno = vmh_b(&p, false);
  static const vm_block_increment_data_t d = {.step = 0.5f};
  increment(&p, &d, vmh_pin(&p, x), VM_ID_NONE, vmh_pin(&p, en), eno);
  vmh_start_scan(&p);

  vmh_pass();
  TEST_ASSERT_EQUAL_FLOAT(1.0f, vmh_get_f(x, 0));
  TEST_ASSERT_FALSE(vmh_get_b(eno));
  TEST_ASSERT_NULL(vmh_write_b(en, true));
  vmh_passes(2);
  TEST_ASSERT_EQUAL_FLOAT(2.0f, vmh_get_f(x, 0));
  TEST_ASSERT_TRUE(vmh_get_b(eno));
}

static void test_decrement_takes_a_wired_step_rounded_and_holds_at_the_ends(void) {
  vmh_prog_t p;
  vmh_init(&p);
  const uint16_t i = vmh_i32(&p, INT32_MIN + 3), by = vmh_f(&p, 2.4f);
  const uint16_t u = vmh_obj(&p, VM_OBJ_U8, 1, VM_OBJ_F_MUTABLE, NULL);
  const uint8_t u0 = 250;
  vmh_data(&p, u, 0, &u0, 1);
  static const vm_block_increment_data_t down = {.step = 1.0f, .dir = VM_INC_DOWN};
  static const vm_block_increment_data_t up = {.step = 4.0f};
  increment(&p, &down, vmh_pin(&p, i), vmh_pin(&p, by), VM_ID_NONE, VM_ID_NONE);
  increment(&p, &up, vmh_pin(&p, u), VM_ID_NONE, VM_ID_NONE, VM_ID_NONE);
  vmh_start_scan(&p);

  vmh_pass();
  TEST_ASSERT_EQUAL_INT32(INT32_MIN + 1, vmh_get_i32(i, 0));  // 2.4 rounds to 2
  TEST_ASSERT_EQUAL_UINT8(254, vmh_get_u8(u, 0));
  vmh_pass();
  TEST_ASSERT_EQUAL_INT32(INT32_MIN, vmh_get_i32(i, 0));
  TEST_ASSERT_EQUAL_UINT8(255, vmh_get_u8(u, 0));
}

/* ---- COUNTER ---- */

typedef struct {
  uint16_t up, down, reset, load, cv, qu, qd;
} counter_t;

static void counter(vmh_prog_t* p, const vm_block_counter_data_t* d, counter_t* c) {
  c->up = vmh_b(p, false);
  c->down = vmh_b(p, false);
  c->reset = vmh_b(p, false);
  c->load = vmh_b(p, false);
  c->cv = vmh_i32(p, 0);
  c->qu = vmh_b(p, false);
  c->qd = vmh_b(p, false);
  const vmh_blk_t b = {.type = VM_BLK_COUNTER, .nin = 4,
                       .in = {vmh_pin(p, c->up), vmh_pin(p, c->down), vmh_pin(p, c->reset), vmh_pin(p, c->load)},
                       .nout = 3, .out = {c->cv, c->qu, c->qd}, .state = d, .state_len = sizeof(*d)};
  vmh_block(p, &b);
}

static void test_counter_counts_rising_edges_up_and_down_to_its_preset(void) {
  vmh_prog_t p;
  vmh_init(&p);
  static vm_block_counter_data_t d;
  d = (vm_block_counter_data_t){.pv = 2, .min = 0, .max = 100};
  counter_t c;
  counter(&p, &d, &c);
  vmh_start_scan(&p);

  vmh_pass();
  TEST_ASSERT_TRUE(vmh_get_b(c.qd));
  TEST_ASSERT_NULL(vmh_write_b(c.up, true));
  vmh_passes(3);  // a level counts once
  TEST_ASSERT_EQUAL_INT32(1, vmh_get_i32(c.cv, 0));
  TEST_ASSERT_FALSE(vmh_get_b(c.qd));
  TEST_ASSERT_NULL(vmh_write_b(c.up, false));
  vmh_pass();
  TEST_ASSERT_NULL(vmh_write_b(c.up, true));
  vmh_pass();
  TEST_ASSERT_EQUAL_INT32(2, vmh_get_i32(c.cv, 0));
  TEST_ASSERT_TRUE(vmh_get_b(c.qu));

  TEST_ASSERT_NULL(vmh_write_b(c.down, true));
  vmh_pass();
  TEST_ASSERT_EQUAL_INT32(1, vmh_get_i32(c.cv, 0));
  TEST_ASSERT_FALSE(vmh_get_b(c.qu));

  TEST_ASSERT_NULL(vmh_write_b(c.load, true));
  vmh_pass();
  TEST_ASSERT_EQUAL_INT32(2, vmh_get_i32(c.cv, 0));  // Load puts the preset
  TEST_ASSERT_NULL(vmh_write_b(c.reset, true));
  vmh_pass();
  TEST_ASSERT_EQUAL_INT32(0, vmh_get_i32(c.cv, 0));  // Reset wins over Load
}

static void test_counter_holds_at_its_limits_or_wraps_round(void) {
  vmh_prog_t p;
  vmh_init(&p);
  static vm_block_counter_data_t held, wrap;
  held = (vm_block_counter_data_t){.pv = 1, .min = 0, .max = 1};
  wrap = (vm_block_counter_data_t){.pv = 1, .min = 0, .max = 1, .flags = VM_CTR_F_WRAP};
  counter_t h, w;
  counter(&p, &held, &h);
  counter(&p, &wrap, &w);
  vmh_start_scan(&p);

  for (int k = 0; k < 2; k++) {
    TEST_ASSERT_NULL(vmh_write_b(h.up, true));
    TEST_ASSERT_NULL(vmh_write_b(w.up, true));
    vmh_pass();
    TEST_ASSERT_NULL(vmh_write_b(h.up, false));
    TEST_ASSERT_NULL(vmh_write_b(w.up, false));
    vmh_pass();
  }
  TEST_ASSERT_EQUAL_INT32(1, vmh_get_i32(h.cv, 0));
  TEST_ASSERT_EQUAL_INT32(0, vmh_get_i32(w.cv, 0));
}

static void test_counter_with_a_range_upside_down_rejects_the_program(void) {
  vmh_prog_t p;
  vmh_init(&p);
  static const vm_block_counter_data_t d = {.min = 5, .max = 4};
  counter_t c;
  counter(&p, &d, &c);
  TEST_ASSERT_TRUE(vmh_has(vmh_load(&p), ERR_VM_BLK_BAD_SHAPE));
}

/* ---- ITERATE ---- */

static vm_iterate_code_t s_iter;

/* ITERATE (block 0) over block 1, an INCREMENT of `var` (an accessor) by 1; its outputs INDEX, then ITEM (VM_ID_NONE:
 * none from there on). */
static void iterate(vmh_prog_t* p, uint16_t array, uint16_t idx, uint16_t item, uint16_t var, uint16_t cap) {
  s_iter = (vm_iterate_code_t){.span = {1, 2}, .max_turns = cap};
  const uint8_t nout = idx == VM_ID_NONE ? 0 : item == VM_ID_NONE ? 1 : 2;
  const vmh_blk_t it = {.type = VM_BLK_ITERATE, .nin = 1, .in = {vmh_pin(p, array)}, .nout = nout, .out = {idx, item},
                        .state = &s_iter, .state_len = sizeof(s_iter)};
  vmh_block(p, &it);
  static const vm_block_increment_data_t one = {.step = 1.0f};
  increment(p, &one, var, VM_ID_NONE, VM_ID_NONE, VM_ID_NONE);
}

/* An array of `n` float objects valued 10, 20, ...: its id. */
static uint16_t objects(vmh_prog_t* p, uint16_t n) {
  const uint16_t arr = vmh_obj(p, VM_OBJ_PTR, n, VM_OBJ_F_MUTABLE, NULL);
  uint16_t kids[8];
  for (uint16_t k = 0; k < n; k++) {
    kids[k] = vmh_f(p, 10.0f * (float)(k + 1));
  }
  vmh_data(p, arr, 0, kids, (uint16_t)(n * sizeof(kids[0])));
  return arr;
}

/* The first element of the object ITEM links: item[0][0]. */
static uint16_t through(vmh_prog_t* p, uint16_t item) {
  const vm_wire_idx_literal_t steps[2] = {{.kind = VM_IDX_LITERAL, .value = 0}, {.kind = VM_IDX_LITERAL, .value = 0}};
  return vmh_acc(p, item, 2, steps, sizeof(steps));
}

static void test_iterate_links_its_item_to_each_element_in_turn(void) {
  vmh_prog_t p;
  vmh_init(&p);
  const uint16_t arr = objects(&p, 3);
  const uint16_t idx = vmh_f(&p, -1.0f), item = vmh_obj(&p, VM_OBJ_PTR, 1, VM_OBJ_F_MUTABLE, NULL);
  iterate(&p, arr, idx, item, through(&p, item), 10);
  vmh_start_scan(&p);

  vmh_pass();
  vm_obj_h* kids = (vm_obj_h*)vmh_object(arr)->payload;
  for (int k = 0; k < 3; k++) {
    float v;
    memcpy(&v, kids[k]->payload, sizeof(v));
    TEST_ASSERT_EQUAL_FLOAT(10.0f * (float)(k + 1) + 1.0f, v);  // each element written through ITEM, once
  }
  TEST_ASSERT_EQUAL_FLOAT(2.0f, vmh_get_f(idx, 0));
  vm_obj_h last;
  memcpy(&last, vmh_object(item)->payload, sizeof(last));
  TEST_ASSERT_EQUAL_PTR(kids[2], last);
}

static void test_iterate_over_numbers_gives_the_index_and_leaves_its_item(void) {
  vmh_prog_t p;
  vmh_init(&p);
  const uint16_t arr = vmh_obj(&p, VM_OBJ_F, 4, VM_OBJ_F_MUTABLE, NULL);
  const uint16_t idx = vmh_f(&p, -1.0f), turns = vmh_f(&p, 0.0f);
  const uint16_t item = vmh_obj(&p, VM_OBJ_PTR, 1, VM_OBJ_F_MUTABLE, NULL);
  iterate(&p, arr, idx, item, vmh_pin(&p, turns), 10);
  vmh_start_scan(&p);
  vmh_pass();
  TEST_ASSERT_EQUAL_FLOAT(4.0f, vmh_get_f(turns, 0));
  TEST_ASSERT_EQUAL_FLOAT(3.0f, vmh_get_f(idx, 0));
  vm_obj_h linked;
  memcpy(&linked, vmh_object(item)->payload, sizeof(linked));
  TEST_ASSERT_NULL(linked);
}

/* Over numbers the app reads ITEM as the array at INDEX: an accessor arr[@idx], the element itself written in place. */
static void test_iterate_over_numbers_writes_each_element_through_array_at_index(void) {
  vmh_prog_t p;
  vmh_init(&p);
  const uint16_t arr = vmh_obj(&p, VM_OBJ_F, 3, VM_OBJ_F_MUTABLE, NULL);
  const float start[3] = {10.0f, 20.0f, 30.0f};
  vmh_data(&p, arr, 0, start, sizeof(start));
  const uint16_t idx = vmh_i32(&p, -1);
  const vm_wire_idx_ref_t at = {.kind = VM_IDX_REF, .acc_id = vmh_pin(&p, idx)};
  iterate(&p, arr, idx, VM_ID_NONE, vmh_acc(&p, arr, 1, &at, sizeof(at)), 10);
  vmh_start_scan(&p);
  vmh_pass();
  for (int k = 0; k < 3; k++) {
    TEST_ASSERT_EQUAL_FLOAT(start[k] + 1.0f, vmh_get_f(arr, k));  // each element once, in place
  }
}

static void test_iterate_over_its_turn_budget_stops_and_reports_once(void) {
  vmh_prog_t p;
  vmh_init(&p);
  const uint16_t arr = vmh_obj(&p, VM_OBJ_F, 8, VM_OBJ_F_MUTABLE, NULL);
  const uint16_t turns = vmh_f(&p, 0.0f);
  iterate(&p, arr, VM_ID_NONE, VM_ID_NONE, vmh_pin(&p, turns), 3);
  vmh_start_scan(&p);
  vmh_passes(2);
  TEST_ASSERT_EQUAL_FLOAT(6.0f, vmh_get_f(turns, 0));  // 3 turns a pass
  TEST_ASSERT_EQUAL_UINT32(1, vmh_errors_with(ERR_VM_FOR_BAD_LOOP));
}

/* ---- EDGE, LATCH ---- */

static uint16_t edge(vmh_prog_t* p, vm_edge_type_e type, uint16_t en, uint16_t eno) {
  static vm_block_edge_data_t d[4];
  static uint8_t n;
  vm_block_edge_data_t* s = &d[n++ % 4];
  vm_edge_init(s, type);
  const vmh_blk_t b = {.type = VM_BLK_EDGE, .nen = 1, .en = {vmh_pin(p, en)}, .state = s, .state_len = sizeof(*s),
                       .has_eno = true, .eno = eno};
  return vmh_block(p, &b);
}

static void test_edge_pulses_one_pass_on_the_change_it_watches(void) {
  vmh_prog_t p;
  vmh_init(&p);
  const uint16_t en = vmh_b(&p, false), up = vmh_b(&p, false), down = vmh_b(&p, false), both = vmh_b(&p, false);
  edge(&p, VM_EDGE_RISING, en, up);
  edge(&p, VM_EDGE_FALLING, en, down);
  edge(&p, VM_EDGE_BOTH, en, both);
  vmh_start_scan(&p);

  vmh_pass();  // the first sample sets the level: no pulse
  TEST_ASSERT_FALSE(vmh_get_b(up) || vmh_get_b(down) || vmh_get_b(both));
  TEST_ASSERT_NULL(vmh_write_b(en, true));
  vmh_pass();
  TEST_ASSERT_TRUE(vmh_get_b(up));
  TEST_ASSERT_FALSE(vmh_get_b(down));
  TEST_ASSERT_TRUE(vmh_get_b(both));
  vmh_pass();  // the level holds: one pass only
  TEST_ASSERT_FALSE(vmh_get_b(up) || vmh_get_b(both));
  TEST_ASSERT_NULL(vmh_write_b(en, false));
  vmh_pass();
  TEST_ASSERT_FALSE(vmh_get_b(up));
  TEST_ASSERT_TRUE(vmh_get_b(down));
  TEST_ASSERT_TRUE(vmh_get_b(both));
}

static uint16_t latch(vmh_prog_t* p, vm_latch_mode_e mode, uint16_t set, uint16_t reset, uint16_t eno) {
  static vm_block_latch_data_t d[2];
  static uint8_t n;
  vm_block_latch_data_t* s = &d[n++ % 2];
  *s = (vm_block_latch_data_t){.mode = (uint8_t)mode};
  const vmh_blk_t b = {.type = VM_BLK_LATCH, .nin = 1, .in = {vmh_pin(p, reset)}, .nen = 1, .en = {vmh_pin(p, set)},
                       .state = s, .state_len = sizeof(*s), .has_eno = true, .eno = eno};
  return vmh_block(p, &b);
}

static void test_latch_holds_a_pulse_until_reset_and_its_mode_decides_a_tie(void) {
  vmh_prog_t p;
  vmh_init(&p);
  const uint16_t set = vmh_b(&p, false), reset = vmh_b(&p, false), sr = vmh_b(&p, false), rs = vmh_b(&p, false);
  latch(&p, VM_LATCH_SET_DOMINANT, set, reset, sr);
  latch(&p, VM_LATCH_RESET_DOMINANT, set, reset, rs);
  vmh_start_scan(&p);

  TEST_ASSERT_NULL(vmh_write_b(set, true));
  vmh_pass();
  TEST_ASSERT_NULL(vmh_write_b(set, false));
  vmh_pass();
  TEST_ASSERT_TRUE(vmh_get_b(sr));  // held after the pulse
  TEST_ASSERT_TRUE(vmh_get_b(rs));

  TEST_ASSERT_NULL(vmh_write_b(reset, true));
  vmh_pass();
  TEST_ASSERT_FALSE(vmh_get_b(sr));
  TEST_ASSERT_FALSE(vmh_get_b(rs));

  TEST_ASSERT_NULL(vmh_write_b(set, true));  // both: the mode wins
  vmh_pass();
  TEST_ASSERT_TRUE(vmh_get_b(sr));
  TEST_ASSERT_FALSE(vmh_get_b(rs));
}

/* ---- TIMER, PERIODIC: program time, step_ms (10) a pass ---- */

static vm_block_timer_data_t s_timer;

static void prog_timer(vmh_prog_t* p, vm_timer_mode_e mode, uint32_t pt_ms, uint16_t* en, uint16_t* q, uint16_t* et) {
  vmh_init(p);
  *en = vmh_b(p, false);
  *q = vmh_b(p, false);
  *et = vmh_u32(p, 0);
  vm_block_timer_init_data(&s_timer, mode, pt_ms, false);
  const vmh_blk_t b = {.type = VM_BLK_TIMER, .nout = 1, .out = {*et}, .nen = 1, .en = {vmh_pin(p, *en)},
                       .state = &s_timer, .state_len = sizeof(s_timer), .has_eno = true, .eno = *q};
  vmh_block(p, &b);
}

static void test_timer_on_delay_turns_on_after_its_preset_and_off_with_its_input(void) {
  vmh_prog_t p;
  uint16_t en, q, et;
  prog_timer(&p, VM_TIMER_TON, 30, &en, &q, &et);
  vmh_start_scan(&p);

  TEST_ASSERT_NULL(vmh_write_b(en, true));
  vmh_passes(3);  // starts, 10, 20
  TEST_ASSERT_FALSE(vmh_get_b(q));
  TEST_ASSERT_EQUAL_UINT32(20, vmh_get_u32(et, 0));
  vmh_pass();
  TEST_ASSERT_TRUE(vmh_get_b(q));
  TEST_ASSERT_EQUAL_UINT32(30, vmh_get_u32(et, 0));

  TEST_ASSERT_NULL(vmh_write_b(en, false));
  vmh_pass();
  TEST_ASSERT_FALSE(vmh_get_b(q));
  TEST_ASSERT_EQUAL_UINT32(0, vmh_get_u32(et, 0));
}

static void test_timer_off_delay_holds_on_for_its_preset_after_the_input_falls(void) {
  vmh_prog_t p;
  uint16_t en, q, et;
  prog_timer(&p, VM_TIMER_TOF, 20, &en, &q, &et);
  vmh_start_scan(&p);

  TEST_ASSERT_NULL(vmh_write_b(en, true));
  vmh_pass();
  TEST_ASSERT_TRUE(vmh_get_b(q));
  TEST_ASSERT_NULL(vmh_write_b(en, false));
  vmh_passes(2);  // falls, 10
  TEST_ASSERT_TRUE(vmh_get_b(q));
  vmh_pass();  // 20
  TEST_ASSERT_FALSE(vmh_get_b(q));
}

static void test_timer_pulse_runs_its_preset_once_started_whatever_the_input(void) {
  vmh_prog_t p;
  uint16_t en, q, et;
  prog_timer(&p, VM_TIMER_TP, 20, &en, &q, &et);
  vmh_start_scan(&p);

  vmh_pass();  // the first sample: a rising edge needs one
  TEST_ASSERT_NULL(vmh_write_b(en, true));
  vmh_pass();
  TEST_ASSERT_TRUE(vmh_get_b(q));
  TEST_ASSERT_NULL(vmh_write_b(en, false));
  vmh_pass();  // 10: still on
  TEST_ASSERT_TRUE(vmh_get_b(q));
  vmh_pass();  // 20: done
  TEST_ASSERT_FALSE(vmh_get_b(q));
}

static vm_block_periodic_data_t s_periodic;

static uint16_t prog_periodic(vmh_prog_t* p, uint32_t period_ms) {
  vmh_init(p);
  const uint16_t tick = vmh_b(p, false);
  s_periodic = (vm_block_periodic_data_t){.period = period_ms, .time_base = VM_TIMER_UNIT_MS};
  const vmh_blk_t b = {.type = VM_BLK_PERIODIC, .state = &s_periodic, .state_len = sizeof(s_periodic),
                       .has_eno = true, .eno = tick};
  vmh_block(p, &b);
  return tick;
}

static void test_periodic_ticks_at_once_then_every_period(void) {
  vmh_prog_t p;
  const uint16_t tick = prog_periodic(&p, 30);
  vmh_start_scan(&p);

  uint32_t ticks = 0;
  bool seen[7];
  for (int i = 0; i < 7; i++) {  // program time 0, 10, ... 60
    vmh_pass();
    seen[i] = vmh_get_b(tick);
    ticks += seen[i];
  }
  TEST_ASSERT_TRUE(seen[0]);
  TEST_ASSERT_TRUE(seen[3]);
  TEST_ASSERT_TRUE(seen[6]);
  TEST_ASSERT_EQUAL_UINT32(3, ticks);
  TEST_ASSERT_EQUAL_UINT32(0, vmh_errors_with(ERR_VM_PERIODIC_OVERRUN));
}

static void test_periodic_shorter_than_a_pass_drops_ticks_and_reports_once(void) {
  vmh_prog_t p;
  const uint16_t tick = prog_periodic(&p, 20);
  const vm_wire_speed_t step = {.factor = 1, .step_ms = 50};
  TEST_ASSERT_NULL(vmh_op(VM_OP_SPEED, &step, sizeof(step)));
  vmh_start_scan(&p);

  vmh_passes(4);
  TEST_ASSERT_TRUE(vmh_get_b(tick));  // late, not skipped: one tick a pass
  TEST_ASSERT_EQUAL_UINT32(1, vmh_errors_with(ERR_VM_PERIODIC_OVERRUN));
}

/* ---- FOR ---- */

static vm_for_code_t s_for;

/* FOR (block 0) over block 1: acc = acc + 1, `turns` times a pass at most `cap`. */
static void prog_for(vmh_prog_t* p, float end, uint16_t cap, uint16_t* acc, uint16_t* idx) {
  vmh_init(p);
  *acc = vmh_f(p, 0.0f);
  *idx = vmh_f(p, -1.0f);
  s_for = (vm_for_code_t){.span = {1, 2}, .k_start = 0.0f, .k_end = end, .k_step = 1.0f, .max_turns = cap,
                          .op = VM_FOR_OP_ADD, .cmp = VM_FOR_CMP_LT};
  const vmh_blk_t f = {.type = VM_BLK_FOR, .nout = 1, .out = {*idx}, .state = &s_for, .state_len = sizeof(s_for)};
  vmh_block(p, &f);
  static expr_t inc;
  const vm_expr_k_t one[] = {{.f = 1.0f}};
  const uint8_t code[] = {VM_EXPR_IN, 0, VM_EXPR_K, 0, VM_EXPR_ADD};
  expr(&inc, one, 1, code, sizeof(code));
  const uint16_t in[] = {vmh_pin(p, *acc)};
  expr_block(p, VM_BLK_EXPR, &inc, 1, in, *acc, VM_ID_NONE);
}

static void test_for_runs_its_span_once_a_turn_inside_the_pass(void) {
  vmh_prog_t p;
  uint16_t acc, idx;
  prog_for(&p, 3.0f, 10, &acc, &idx);
  vmh_start_scan(&p);

  vmh_pass();
  TEST_ASSERT_EQUAL_FLOAT(3.0f, vmh_get_f(acc, 0));  // its span runs only in its turns
  TEST_ASSERT_EQUAL_FLOAT(2.0f, vmh_get_f(idx, 0));
  vmh_pass();
  TEST_ASSERT_EQUAL_FLOAT(6.0f, vmh_get_f(acc, 0));
}

static void test_for_over_its_turn_budget_stops_and_reports_once(void) {
  vmh_prog_t p;
  uint16_t acc, idx;
  prog_for(&p, 100.0f, 5, &acc, &idx);
  vmh_start_scan(&p);

  vmh_passes(2);
  TEST_ASSERT_EQUAL_FLOAT(10.0f, vmh_get_f(acc, 0));  // 5 turns a pass
  TEST_ASSERT_EQUAL_UINT32(1, vmh_errors_with(ERR_VM_FOR_BAD_LOOP));
}

/* ---- MAP ---- */

static uint16_t map(vmh_prog_t* p, const vm_block_map_data_t* d, uint16_t x, uint16_t y) {
  const vmh_blk_t b = {.type = VM_BLK_MAP, .nin = 1, .in = {vmh_pin(p, x)}, .nout = 1, .out = {y}, .state = d,
                       .state_len = sizeof(*d)};
  return vmh_block(p, &b);
}

static void test_map_scales_along_its_curve_and_clamps_when_asked(void) {
  vmh_prog_t p;
  vmh_init(&p);
  const uint16_t x = vmh_f(&p, 5.0f), lin = vmh_f(&p, 0.0f), held = vmh_f(&p, 0.0f), sq = vmh_f(&p, 0.0f);
  static const vm_block_map_data_t d_lin = {.in_min = 0, .in_max = 10, .out_min = 0, .out_max = 100};
  static const vm_block_map_data_t d_held = {.in_min = 0, .in_max = 10, .out_min = 0, .out_max = 100, .clamp = 1};
  static const vm_block_map_data_t d_sq = {.in_min = 0, .in_max = 10, .out_min = 0, .out_max = 100,
                                           .curve = VM_MAP_SQUARE};
  map(&p, &d_lin, x, lin);
  map(&p, &d_held, x, held);
  map(&p, &d_sq, x, sq);
  vmh_start_scan(&p);

  vmh_pass();
  TEST_ASSERT_EQUAL_FLOAT(50.0f, vmh_get_f(lin, 0));
  TEST_ASSERT_EQUAL_FLOAT(50.0f, vmh_get_f(held, 0));
  TEST_ASSERT_EQUAL_FLOAT(25.0f, vmh_get_f(sq, 0));

  TEST_ASSERT_NULL(vmh_write_f(x, 20.0f));
  vmh_pass();
  TEST_ASSERT_EQUAL_FLOAT(200.0f, vmh_get_f(lin, 0));  // linear goes on past the end
  TEST_ASSERT_EQUAL_FLOAT(100.0f, vmh_get_f(held, 0));
  TEST_ASSERT_EQUAL_FLOAT(100.0f, vmh_get_f(sq, 0));  // a curve is always held
}

static void test_map_with_an_empty_input_range_rejects_the_program(void) {
  vmh_prog_t p;
  vmh_init(&p);
  const uint16_t x = vmh_f(&p, 0.0f), y = vmh_f(&p, 0.0f);
  static const vm_block_map_data_t d = {.in_min = 1, .in_max = 1, .out_min = 0, .out_max = 1};
  map(&p, &d, x, y);
  TEST_ASSERT_TRUE(vmh_has(vmh_load(&p), ERR_VM_BLK_BAD_SHAPE));
}

/* ---- RANDOM ---- */

static uint16_t random_block(vmh_prog_t* p, const vm_block_random_data_t* d, uint16_t y) {
  const vmh_blk_t b = {.type = VM_BLK_RANDOM, .nout = 1, .out = {y}, .state = d, .state_len = sizeof(*d)};
  return vmh_block(p, &b);
}

static void test_random_spreads_the_generator_word_over_its_range(void) {
  vmh_prog_t p;
  vmh_init(&p);
  const uint16_t num = vmh_f(&p, 0.0f), die = vmh_f(&p, 0.0f);
  static const vm_block_random_data_t d_num = {.min = -1.0f, .max = 1.0f};
  static const vm_block_random_data_t d_die = {.min = 0.5f, .max = 6.0f, .whole = 1};  // 1..6, ends included
  random_block(&p, &d_num, num);
  random_block(&p, &d_die, die);
  vmh_start_scan(&p);

  host_random_set(0);
  vmh_pass();
  TEST_ASSERT_EQUAL_FLOAT(-1.0f, vmh_get_f(num, 0));
  TEST_ASSERT_EQUAL_FLOAT(1.0f, vmh_get_f(die, 0));

  host_random_set(0x80000000u);
  vmh_pass();
  TEST_ASSERT_EQUAL_FLOAT(0.0f, vmh_get_f(num, 0));
  TEST_ASSERT_EQUAL_FLOAT(3.0f, vmh_get_f(die, 0));  // 0x80000000 % 6 is 2

  host_random_set(0xFFFFFFFFu);
  vmh_pass();
  TEST_ASSERT_TRUE(vmh_get_f(num, 0) < 1.0f);  // the top is never quite reached
  TEST_ASSERT_EQUAL_FLOAT(4.0f, vmh_get_f(die, 0));  // 0xFFFFFFFF % 6 is 3

  host_random_set(5);
  vmh_pass();
  TEST_ASSERT_EQUAL_FLOAT(6.0f, vmh_get_f(die, 0));
}

static void test_random_with_no_value_in_its_range_rejects_the_program(void) {
  static const vm_block_random_data_t bad[] = {
      {.min = 2.0f, .max = 1.0f},                // upside down
      {.min = 0.2f, .max = 0.8f, .whole = 1},    // no whole number between
      {.min = 0.0f, .max = 1e9f, .whole = 1},    // more whole numbers than a float holds
  };
  for (size_t i = 0; i < sizeof(bad) / sizeof(bad[0]); i++) {
    vmh_prog_t p;
    vmh_init(&p);
    random_block(&p, &bad[i], vmh_f(&p, 0.0f));
    TEST_ASSERT_TRUE(vmh_has(vmh_load(&p), ERR_VM_BLK_BAD_SHAPE));
    vmh_clean();
  }
}

/* ---- CLOCK ---- */

static uint16_t clock_block(vmh_prog_t* p, const vm_block_clock_data_t* d, uint16_t time, uint16_t uptime,
                            uint16_t eno) {
  const vmh_blk_t b = {.type = VM_BLK_CLOCK, .nout = 2, .out = {time, uptime}, .state = d, .state_len = sizeof(*d),
                       .has_eno = eno != VM_ID_NONE, .eno = eno};
  return vmh_block(p, &b);
}

static void test_clock_gives_the_zoned_time_once_set_and_the_uptime_in_its_unit(void) {
  vmh_prog_t p;
  vmh_init(&p);
  const uint16_t time = vmh_i32(&p, -1), uptime = vmh_i32(&p, -1), set = vmh_b(&p, true);
  static const vm_block_clock_data_t d = {.offset_min = 120, .unit = VM_TIMER_UNIT_MIN};
  clock_block(&p, &d, time, uptime, set);
  vmh_start_scan(&p);

  host_time_set(150000u);  // 2.5 min since the start: 2 whole minutes
  vmh_pass();
  TEST_ASSERT_EQUAL_INT32(0, vmh_get_i32(time, 0));  // never set
  TEST_ASSERT_EQUAL_INT32(2, vmh_get_i32(uptime, 0));
  TEST_ASSERT_FALSE(vmh_get_b(set));

  TEST_ASSERT_TRUE(board_time_set(1700000000500ull));
  vmh_pass();
  TEST_ASSERT_EQUAL_INT32(1700000000 + 7200, vmh_get_i32(time, 0));
  TEST_ASSERT_TRUE(vmh_get_b(set));
}

static void test_clock_with_no_time_zone_or_unit_rejects_the_program(void) {
  static const vm_block_clock_data_t bad[] = {
      {.offset_min = 841},
      {.offset_min = -721},
      {.unit = VM_TIMER_UNIT_CNT},
  };
  for (size_t i = 0; i < sizeof(bad) / sizeof(bad[0]); i++) {
    vmh_prog_t p;
    vmh_init(&p);
    clock_block(&p, &bad[i], vmh_i32(&p, 0), vmh_i32(&p, 0), VM_ID_NONE);
    TEST_ASSERT_TRUE(vmh_has(vmh_load(&p), ERR_VM_BLK_BAD_SHAPE));
    vmh_clean();
  }
}

/* ---- ACTION, ON_EVENT ---- */

static void test_action_runs_its_record_once_per_rising_enable(void) {
  vmh_prog_t p;
  vmh_init(&p);
  const uint16_t en = vmh_b(&p, false);
  static const vm_block_action_data_t d = {.action_id = 77};
  const vmh_blk_t b = {.type = VM_BLK_ACTION, .nen = 1, .en = {vmh_pin(&p, en)}, .state = &d, .state_len = sizeof(d)};
  vmh_block(&p, &b);
  vmh_start_scan(&p);

  vmh_pass();
  TEST_ASSERT_EQUAL_UINT32(0, s_actions);
  TEST_ASSERT_NULL(vmh_write_b(en, true));
  vmh_passes(3);
  TEST_ASSERT_EQUAL_UINT32(1, s_actions);
  TEST_ASSERT_EQUAL_UINT32(77, s_action);
  TEST_ASSERT_NULL(vmh_write_b(en, false));
  vmh_pass();
  TEST_ASSERT_NULL(vmh_write_b(en, true));
  vmh_pass();
  TEST_ASSERT_EQUAL_UINT32(2, s_actions);
}

static void test_action_with_no_enable_runs_once_at_the_start(void) {
  vmh_prog_t p;
  vmh_init(&p);
  static const vm_block_action_data_t d = {.action_id = 5};
  const vmh_blk_t b = {.type = VM_BLK_ACTION, .state = &d, .state_len = sizeof(d)};
  vmh_block(&p, &b);
  vmh_start_scan(&p);
  vmh_passes(3);
  TEST_ASSERT_EQUAL_UINT32(1, s_actions);
  TEST_ASSERT_EQUAL_UINT32(5, s_action);
}

static void test_action_with_no_record_rejects_the_program(void) {
  vmh_prog_t p;
  vmh_init(&p);
  static const vm_block_action_data_t d = {.action_id = 0};
  const vmh_blk_t b = {.type = VM_BLK_ACTION, .state = &d, .state_len = sizeof(d)};
  vmh_block(&p, &b);
  TEST_ASSERT_TRUE(vmh_has(vmh_load(&p), ERR_VM_BLK_BAD_SHAPE));
}

/* ---- SHOW_SCREEN ---- */

static void test_show_screen_shows_its_screen_once_per_rising_enable(void) {
  vmh_prog_t p;
  vmh_init(&p);
  const uint16_t en = vmh_b(&p, false);
  static const vm_block_show_screen_data_t d = {.screen = 3};
  const vmh_blk_t b = {.type = VM_BLK_SHOW_SCREEN, .nen = 1, .en = {vmh_pin(&p, en)}, .state = &d, .state_len = sizeof(d)};
  vmh_block(&p, &b);
  vmh_start_scan(&p);

  vmh_pass();
  TEST_ASSERT_EQUAL_UINT32(0, s_shows);
  TEST_ASSERT_NULL(vmh_write_b(en, true));
  vmh_passes(3);
  TEST_ASSERT_EQUAL_UINT32(1, s_shows);
  TEST_ASSERT_EQUAL_UINT8(3, s_screen);
  TEST_ASSERT_NULL(vmh_write_b(en, false));
  vmh_pass();
  TEST_ASSERT_NULL(vmh_write_b(en, true));
  vmh_pass();
  TEST_ASSERT_EQUAL_UINT32(2, s_shows);
}

static void test_show_screen_with_no_screen_rejects_the_program(void) {
  vmh_prog_t p;
  vmh_init(&p);
  static const vm_block_show_screen_data_t d = {.screen = 0};
  const vmh_blk_t b = {.type = VM_BLK_SHOW_SCREEN, .state = &d, .state_len = sizeof(d)};
  vmh_block(&p, &b);
  TEST_ASSERT_TRUE(vmh_has(vmh_load(&p), ERR_VM_BLK_BAD_SHAPE));
}

#define T_EV_MODULE 0x7Eu  // a module no other code publishes under

static void publish(uint8_t code, uint16_t source, int32_t value) {
  const sys_event_key_t key = {.tag = EVT_TAG(T_EV_MODULE, code), .source = source, .channel = 1};
  TEST_ASSERT_NULL(sys_event_publish(key, 0, &value, sizeof(value)));
}

static void test_on_event_pulses_on_the_pass_of_a_matching_event_with_its_value(void) {
  vmh_prog_t p;
  vmh_init(&p);
  const uint16_t value = vmh_i32(&p, 0), eno = vmh_b(&p, false);
  static const vm_block_on_event_data_t filter = {
      .tag = EVT_TAG(T_EV_MODULE, 3), .source = SYS_EVENT_ANY_SOURCE, .channel = SYS_EVENT_ANY_CHANNEL};
  const vmh_blk_t b = {.type = VM_BLK_ON_EVENT, .nout = 1, .out = {value}, .state = &filter,
                       .state_len = sizeof(filter), .has_eno = true, .eno = eno};
  vmh_block(&p, &b);
  vmh_start_scan(&p);

  publish(4, 9, 11);  // another code
  vmh_pass();
  TEST_ASSERT_FALSE(vmh_get_b(eno));

  publish(3, 9, 22);
  publish(3, 8, 33);  // two in one pass: one pulse, the last value
  vmh_pass();
  TEST_ASSERT_TRUE(vmh_get_b(eno));
  TEST_ASSERT_EQUAL_INT32(33, vmh_get_i32(value, 0));

  vmh_pass();  // an event lives one pass
  TEST_ASSERT_FALSE(vmh_get_b(eno));
  TEST_ASSERT_EQUAL_INT32(33, vmh_get_i32(value, 0));
}

/* ---- MQTT_SEND, MQTT_RECV ---- */

static void test_mqtt_send_publishes_on_rising_edge_and_ignores_offline(void) {
  vmh_prog_t p;
  vmh_init(&p);
  const uint16_t en = vmh_b(&p, false), val = vmh_f(&p, 23.5f), eno = vmh_b(&p, false);
  static const vm_block_mqtt_send_data_t cfg = {.channel = 0x10u};
  const vmh_blk_t b = {.type = VM_BLK_MQTT_SEND, .nin = 1, .in = {vmh_pin(&p, val)}, .nen = 1, .en = {vmh_pin(&p, en)},
                       .state = &cfg, .state_len = sizeof(cfg), .has_eno = true, .eno = eno};
  vmh_block(&p, &b);
  vmh_start_scan(&p);

  vmh_pass();
  TEST_ASSERT_EQUAL_UINT32(0, s_mqtt_tx_count);
  TEST_ASSERT_FALSE(vmh_get_b(eno));

  TEST_ASSERT_NULL(vmh_write_b(en, true));
  vmh_pass();
  TEST_ASSERT_EQUAL_UINT32(1, s_mqtt_tx_count);
  TEST_ASSERT_EQUAL_UINT8(0x10u, s_mqtt_tx_channel);
  TEST_ASSERT_EQUAL_STRING("23.5", s_mqtt_tx_buf);
  TEST_ASSERT_TRUE(vmh_get_b(eno));

  vmh_pass();  // stays high: does not fire again
  TEST_ASSERT_EQUAL_UINT32(1, s_mqtt_tx_count);
  TEST_ASSERT_FALSE(vmh_get_b(eno));

  // Offline: ENO stays false without faulting the block.
  s_mqtt_offline = true;
  TEST_ASSERT_NULL(vmh_write_b(en, false));
  vmh_pass();
  TEST_ASSERT_NULL(vmh_write_b(en, true));
  vmh_pass();
  TEST_ASSERT_EQUAL_UINT32(1, s_mqtt_tx_count);
  TEST_ASSERT_FALSE(vmh_get_b(eno));
}

static void test_mqtt_send_with_no_channel_rejects_the_program(void) {
  vmh_prog_t p;
  vmh_init(&p);
  const uint16_t val = vmh_i32(&p, 1);
  static const vm_block_mqtt_send_data_t cfg = {.channel = 0u};
  const vmh_blk_t b = {.type = VM_BLK_MQTT_SEND, .nin = 1, .in = {vmh_pin(&p, val)},
                       .state = &cfg, .state_len = sizeof(cfg)};
  vmh_block(&p, &b);
  err_h err = vmh_load(&p);
  TEST_ASSERT_NOT_NULL(err);
  err_free(err);
}

static void test_mqtt_recv_pulses_and_parses_numbers_and_keywords(void) {
  vmh_prog_t p;
  vmh_init(&p);
  const uint16_t out = vmh_f(&p, 0.0f), eno = vmh_b(&p, false);
  static const vm_block_mqtt_recv_data_t cfg = {.channel = 0x11u};
  const vmh_blk_t b = {.type = VM_BLK_MQTT_RECV, .nout = 1, .out = {out},
                       .state = &cfg, .state_len = sizeof(cfg), .has_eno = true, .eno = eno};
  vmh_block(&p, &b);
  vmh_start_scan(&p);

  vmh_pass();
  TEST_ASSERT_FALSE(vmh_get_b(eno));

  mqtt_inject_rx(0x11u, "42.25");
  vmh_pass();
  TEST_ASSERT_TRUE(vmh_get_b(eno));
  TEST_ASSERT_EQUAL_FLOAT(42.25f, vmh_get_f(out, 0));

  vmh_pass();  // no newer message: ENO drops, value stays
  TEST_ASSERT_FALSE(vmh_get_b(eno));
  TEST_ASSERT_EQUAL_FLOAT(42.25f, vmh_get_f(out, 0));

  mqtt_inject_rx(0x11u, "true");
  vmh_pass();
  TEST_ASSERT_TRUE(vmh_get_b(eno));
  TEST_ASSERT_EQUAL_FLOAT(1.0f, vmh_get_f(out, 0));
}

static void test_mqtt_json_folder_send_and_recv_pointer(void) {
  vmh_prog_t p;
  vmh_init(&p);

  /* Build a folder `telemetry` containing `temp` (23.5f) and `ok` (true), and a 1-slot PTR cell `rx_ptr` for MQTT_RECV. */
  const uint16_t temp = vmh_obj(&p, VM_OBJ_F, 1, VM_OBJ_F_MUTABLE, "temp");
  const float tv = 23.5f;
  vmh_data(&p, temp, 0, &tv, sizeof(tv));
  const uint16_t ok = vmh_obj(&p, VM_OBJ_B, 1, VM_OBJ_F_MUTABLE, "ok");
  const uint8_t ov = 1u;
  vmh_data(&p, ok, 0, &ov, sizeof(ov));
  const uint16_t folder = vmh_obj(&p, VM_OBJ_PTR, 2, VM_OBJ_F_MUTABLE, "telemetry");
  const uint16_t kids[2] = {temp, ok};
  vmh_data(&p, folder, 0, kids, sizeof(kids));

  const uint16_t rx_ptr = vmh_obj(&p, VM_OBJ_PTR, 1, VM_OBJ_F_MUTABLE, "rx");
  const uint16_t send_eno = vmh_b(&p, false);
  const uint16_t recv_eno = vmh_b(&p, false);

  static const vm_block_mqtt_send_data_t send_cfg = {.channel = 0x12u};
  static const vm_block_mqtt_recv_data_t recv_cfg = {.channel = 0x12u};
  const vmh_blk_t b_send = {.type = VM_BLK_MQTT_SEND, .nin = 1, .in = {vmh_pin(&p, folder)},
                            .state = &send_cfg, .state_len = sizeof(send_cfg), .has_eno = true, .eno = send_eno};
  const vmh_blk_t b_recv = {.type = VM_BLK_MQTT_RECV, .nout = 1, .out = {rx_ptr},
                            .state = &recv_cfg, .state_len = sizeof(recv_cfg), .has_eno = true, .eno = recv_eno};
  vmh_block(&p, &b_send);
  vmh_block(&p, &b_recv);
  vmh_start_scan(&p);

  /* Pass 1: MQTT_SEND serializes folder as JSON. */
  vmh_pass();
  TEST_ASSERT_TRUE(vmh_get_b(send_eno));
  TEST_ASSERT_EQUAL_STRING("{\"temp\":23.5,\"ok\":true}", s_mqtt_tx_buf);

  /* Pass 2: Inject nested JSON into MQTT_RECV -> links dynamic folder into rx_ptr[0]. */
  mqtt_inject_rx(0x12u, "{\"motor\":{\"speed\":120},\"ok\":false}");
  vmh_pass();
  TEST_ASSERT_TRUE(vmh_get_b(recv_eno));
  vm_obj_h ptr_obj = vm_obj_get_by_id(rx_ptr);
  TEST_ASSERT_NOT_NULL(ptr_obj);
  vm_obj_h root = ((vm_obj_h*)ptr_obj->payload)[0];
  TEST_ASSERT_NOT_NULL(root);
  TEST_ASSERT_EQUAL_UINT8(VM_OBJ_PTR, root->head.d.obj_t);
  char roundtrip[128];
  size_t rlen = 0u;
  TEST_ASSERT_NULL(vm_obj_to_json(root, roundtrip, sizeof(roundtrip), &rlen));
  TEST_ASSERT_EQUAL_STRING("{\"motor\":{\"speed\":120},\"ok\":false}", roundtrip);
}

int main(void) {
  vmh_boot();
  UNITY_BEGIN();
  RUN_TEST(test_expr_computes_its_formula_every_pass);
  RUN_TEST(test_expr_division_by_zero_reports_once_and_keeps_the_result);
  RUN_TEST(test_expr_code_that_underflows_the_stack_rejects_the_program);
  RUN_TEST(test_expr_bit_works_on_u32);
  RUN_TEST(test_if_drives_one_of_its_two_gates_by_its_condition);
  RUN_TEST(test_if_with_a_formula_routes_by_its_value);
  RUN_TEST(test_if_with_a_formula_of_an_unwired_input_rejects_the_program);
  RUN_TEST(test_switch_drives_the_selected_case_and_none_out_of_range);
  RUN_TEST(test_set_copies_its_source_while_enabled);
  RUN_TEST(test_set_without_a_source_writes_its_constant_converted);
  RUN_TEST(test_set_with_a_constant_that_is_not_finite_rejects_the_program);
  RUN_TEST(test_clone_builds_a_copy_once_then_refills_it_in_place);
  RUN_TEST(test_increment_adds_its_step_on_every_enabled_pass);
  RUN_TEST(test_decrement_takes_a_wired_step_rounded_and_holds_at_the_ends);
  RUN_TEST(test_counter_counts_rising_edges_up_and_down_to_its_preset);
  RUN_TEST(test_counter_holds_at_its_limits_or_wraps_round);
  RUN_TEST(test_counter_with_a_range_upside_down_rejects_the_program);
  RUN_TEST(test_iterate_links_its_item_to_each_element_in_turn);
  RUN_TEST(test_iterate_over_numbers_gives_the_index_and_leaves_its_item);
  RUN_TEST(test_iterate_over_numbers_writes_each_element_through_array_at_index);
  RUN_TEST(test_iterate_over_its_turn_budget_stops_and_reports_once);
  RUN_TEST(test_edge_pulses_one_pass_on_the_change_it_watches);
  RUN_TEST(test_latch_holds_a_pulse_until_reset_and_its_mode_decides_a_tie);
  RUN_TEST(test_timer_on_delay_turns_on_after_its_preset_and_off_with_its_input);
  RUN_TEST(test_timer_off_delay_holds_on_for_its_preset_after_the_input_falls);
  RUN_TEST(test_timer_pulse_runs_its_preset_once_started_whatever_the_input);
  RUN_TEST(test_periodic_ticks_at_once_then_every_period);
  RUN_TEST(test_periodic_shorter_than_a_pass_drops_ticks_and_reports_once);
  RUN_TEST(test_for_runs_its_span_once_a_turn_inside_the_pass);
  RUN_TEST(test_for_over_its_turn_budget_stops_and_reports_once);
  RUN_TEST(test_map_scales_along_its_curve_and_clamps_when_asked);
  RUN_TEST(test_map_with_an_empty_input_range_rejects_the_program);
  RUN_TEST(test_random_spreads_the_generator_word_over_its_range);
  RUN_TEST(test_random_with_no_value_in_its_range_rejects_the_program);
  RUN_TEST(test_clock_gives_the_zoned_time_once_set_and_the_uptime_in_its_unit);
  RUN_TEST(test_clock_with_no_time_zone_or_unit_rejects_the_program);
  RUN_TEST(test_action_runs_its_record_once_per_rising_enable);
  RUN_TEST(test_action_with_no_enable_runs_once_at_the_start);
  RUN_TEST(test_action_with_no_record_rejects_the_program);
  RUN_TEST(test_show_screen_shows_its_screen_once_per_rising_enable);
  RUN_TEST(test_show_screen_with_no_screen_rejects_the_program);
  RUN_TEST(test_on_event_pulses_on_the_pass_of_a_matching_event_with_its_value);
  RUN_TEST(test_mqtt_send_publishes_on_rising_edge_and_ignores_offline);
  RUN_TEST(test_mqtt_send_with_no_channel_rejects_the_program);
  RUN_TEST(test_mqtt_recv_pulses_and_parses_numbers_and_keywords);
  RUN_TEST(test_mqtt_json_folder_send_and_recv_pointer);
  return UNITY_END();
}
