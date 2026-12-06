# vm_screen_adapter: which of the program's values set the widgets of the screen, a label's text through a template
# (VM_SCREEN_ADAPTER.MD); its router and its reading of the VM (vm_impl). WHOLE_ARCHIVE: the error tags and the
# router self-register.
idf_component_register(
    SRCS "vm_screen_adapter.c" "vm_screen_template.c" "router/vm_screen_router.c" "vm_impl/vm_screen_source_vm.c"
    INCLUDE_DIRS "." "errors" "router"
    REQUIRES errors utils cmd router sys_event
    PRIV_REQUIRES freertos sys_screen vm_core
    WHOLE_ARCHIVE
)
