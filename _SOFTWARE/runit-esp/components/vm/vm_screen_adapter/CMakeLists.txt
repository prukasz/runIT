# vm_screen_adapter: which of the program's values set the widgets of the screen (VM_SCREEN_ADAPTER.MD) and its router.
# WHOLE_ARCHIVE: the error tags and the router self-register.
idf_component_register(
    SRCS "vm_screen_adapter.c" "vm_screen_template.c" "router/vm_screen_router.c"
    INCLUDE_DIRS "." "errors" "router"
    REQUIRES errors utils cmd router router_queue sys_screen sys_session
    PRIV_REQUIRES freertos sys_event vm_core
    WHOLE_ARCHIVE
)
