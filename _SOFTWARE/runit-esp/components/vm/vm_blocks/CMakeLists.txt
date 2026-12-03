# The VM palette: the block types (VM_BLOCKS.MD). A block is one source, as a device driver: its number
# (VM_BLOCK_TYPE_DECLARE), its state and its VM_BLOCK_TYPE_DEFINE, an entry of a linker set; nothing references a
# block, so the component is linked WHOLE_ARCHIVE. Only the parts blocks share have headers (the include dirs).
#
#   core/                 logic blocks (expressions, flow, state, actions, events)
#   device-contract/      one block per device contract, on one engine (vm_block_device.c)
#   device-custom-block/  a block for the own ops of one device type, on the same engine
idf_component_register(
    SRCS "core/expr_core/vm_expr_core.c"
         "core/expr/vm_block_expr.c" "core/expr_bit/vm_block_expr_bit.c"
         "core/if/vm_block_if.c" "core/switch/vm_block_switch.c" "core/for/vm_block_for.c"
         "core/set/vm_block_set.c" "core/clone/vm_block_clone.c" "core/action/vm_block_action.c"
         "core/on_event/vm_block_on_event.c" "core/edge/vm_block_edge.c" "core/timer/vm_block_timer.c"
         "core/latch/vm_block_latch.c" "core/periodic/vm_block_periodic.c" "core/map/vm_block_map.c"
         "core/random/vm_block_random.c"
         "device-contract/vm_block_device.c"
         "device-contract/io/vm_block_io.c" "device-contract/hbridge/vm_block_hbridge.c"
         "device-contract/power_monitor/vm_block_power_monitor.c"
         "device-contract/power_supply/vm_block_power_supply.c"
         "device-contract/power_usb_pd/vm_block_power_usb_pd.c"
         "device-contract/power_vreg/vm_block_power_vreg.c"
         "device-custom-block/servo/vm_block_servo.c" "device-custom-block/dc_motor/vm_block_dc_motor.c"
         "device-custom-block/drv8962/vm_block_drv8962.c" "device-custom-block/tps55289/vm_block_tps55289.c"
    INCLUDE_DIRS "core/expr_core" "core/branch_core" "core/time_core" "device-contract"
    REQUIRES vm_core errors utils sys_event sys_device sys_session sys_watch
             sys_io_contract sys_hbridge_contract sys_power_contract
    WHOLE_ARCHIVE
)

# Same reason as the core: the blocks are the hot path.
target_compile_options(${COMPONENT_LIB} PRIVATE -O2)
