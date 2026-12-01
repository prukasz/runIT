if(NOT DEFINED ENV{IDF_PATH})
    set(ENV{IDF_PATH} "C:/esp/v6.1/esp-idf")
endif()

# The firmware's project setup, included by runit-esp/CMakeLists.txt and by _SOFTWARE/CMakeLists.txt (the ESP-IDF
# extension building the _SOFTWARE folder of runit.code-workspace, into _SOFTWARE/build). Paths are taken from this
# file's folder, so both builds use runit-esp/sdkconfig and the same components.
set(RUNIT_ESP "${CMAKE_CURRENT_LIST_DIR}")
if(NOT SDKCONFIG)
    set(SDKCONFIG "${RUNIT_ESP}/sdkconfig")
endif()
if(NOT SDKCONFIG_DEFAULTS)
    set(SDKCONFIG_DEFAULTS "${RUNIT_ESP}/sdkconfig.defaults")
endif()

include($ENV{IDF_PATH}/tools/cmake/project.cmake)

# The firmware: a project of its own (its sdkconfig and build/). components/ holds the components, grouped by layer
# (core -> sys -> devices/{soc,chips,virtual} -> vm). A component is built when its folder is found here.
list(APPEND EXTRA_COMPONENT_DIRS "${RUNIT_ESP}/components/core")
list(APPEND EXTRA_COMPONENT_DIRS "${RUNIT_ESP}/components/sys")
list(APPEND EXTRA_COMPONENT_DIRS "${RUNIT_ESP}/components/sys/bus")
list(APPEND EXTRA_COMPONENT_DIRS "${RUNIT_ESP}/components/sys/wireless")
list(APPEND EXTRA_COMPONENT_DIRS "${RUNIT_ESP}/components/devices/soc")
list(APPEND EXTRA_COMPONENT_DIRS "${RUNIT_ESP}/components/devices/chips")
list(APPEND EXTRA_COMPONENT_DIRS "${RUNIT_ESP}/components/devices/virtual")
list(APPEND EXTRA_COMPONENT_DIRS "${RUNIT_ESP}/components/providers")
list(APPEND EXTRA_COMPONENT_DIRS "${RUNIT_ESP}/components/vm")
list(APPEND EXTRA_COMPONENT_DIRS "${RUNIT_ESP}/components/app")

# ESP-IDF finds main/ only beside the top-level CMakeLists.txt.
if(NOT CMAKE_SOURCE_DIR STREQUAL RUNIT_ESP)
    list(APPEND EXTRA_COMPONENT_DIRS "${RUNIT_ESP}/main")
endif()
