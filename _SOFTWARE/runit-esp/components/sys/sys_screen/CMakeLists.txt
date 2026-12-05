# sys_screen: LVGL screens and widgets built from frames (SYS_SCREEN.MD).
# ".." for "sys_screen/..." includes. WHOLE_ARCHIVE: the error tags self-register via a constructor.
idf_component_register(
    SRCS "errors/sys_screen_errors.c"
    INCLUDE_DIRS "." "errors" ".."
    REQUIRES errors utils
    WHOLE_ARCHIVE
)
