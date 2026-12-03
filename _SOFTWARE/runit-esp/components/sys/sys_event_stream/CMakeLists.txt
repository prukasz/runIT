# The events as a port of the data matrix, both ways (SYS_EVENT_STREAM.MD). Apart from sys_event, which knows no port.
# WHOLE_ARCHIVE: registers its port and listeners in a constructor and its router (ROUTER_MODULE_REGISTER), with no
# symbol called from outside.
idf_component_register(
    SRCS "sys_event_stream.c" "router/sys_event_stream_router.c"
    INCLUDE_DIRS "." "router"
    REQUIRES errors data_matrix sys_event router utils
    PRIV_REQUIRES cmd router_queue sys_session
    WHOLE_ARCHIVE
)
